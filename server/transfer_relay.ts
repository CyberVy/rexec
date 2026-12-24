import { TRANSFER_IDLE_TIMEOUT_MS } from "@core/file"
import type {
    FilePullEndMessage,
    FilePullMetaMessage,
    FilePullStartMessage,
    FilePushEndMessage,
    FilePushStartMessage,
    HubToAgentMessage,
    TransferCreditMessage,
    TransferErrorMessage
} from "@core/protocol"
import { LINK_PONG_PAYLOAD, TRANSFER_ID_BYTES, decode_transfer_frame, is_link_ping } from "@core/transport"
import { CALLER_IDLE_MS, accepted_token, get_cors_headers, read_ws_bytes } from "./utils"

type AgentFileMessage =
    | FilePullMetaMessage
    | FilePullEndMessage
    | FilePushEndMessage
    | TransferCreditMessage
    | TransferErrorMessage

type CallerFileMessage =
    | FilePullStartMessage
    | FilePushStartMessage
    | FilePushEndMessage
    | TransferCreditMessage
    | TransferErrorMessage

interface ActiveTransfer {
    transfer_id: string
    token: string
    caller_ws: WebSocket
    agent_ws: WebSocket
    timeout_id?: ReturnType<typeof setTimeout>
}

interface CallerFileConn {
    token: string
    ws: WebSocket
    transfers: Set<string>
    idle_timer: ReturnType<typeof setTimeout> | null
}

function send_json(ws: WebSocket, msg: unknown): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false
    try {
        ws.send(JSON.stringify(msg))
        return true
    } catch {
        return false
    }
}

/**
 * Symmetric WebSocket-to-WebSocket file transfer relay bridging `/ws/file`
 * callers to `/ws/agent/file`. Forwards control frames, binary transfer frames,
 * and end-to-end `transfer:credit` messages directly without buffering payloads
 * in the Durable Object.
 */
export class TransferRelay {
    private readonly transfers = new Map<string, ActiveTransfer>()
    private readonly callers = new Map<WebSocket, CallerFileConn>()

    public constructor(
        private readonly send: (ws: WebSocket, msg: HubToAgentMessage) => void,
        private readonly get_open_ws: (token: string) => WebSocket | undefined
    ) {}

    public handle_ws(request: Request, url: URL): Response {
        if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
            return new Response("Expected WebSocket Upgrade", { status: 426, headers: get_cors_headers(request) })
        }

        const token = accepted_token(request, url)
        const pair = new WebSocketPair()
        const [client, server] = Object.values(pair)
        server.accept()

        const conn: CallerFileConn = {
            token,
            ws: server,
            transfers: new Set(),
            idle_timer: null
        }
        this.callers.set(server, conn)

        const reset_idle = () => {
            if (conn.idle_timer) clearTimeout(conn.idle_timer)
            conn.idle_timer = setTimeout(() => {
                this.cleanup_caller(server, "Caller idle timeout")
                try {
                    server.close(1000, "Idle timeout")
                } catch {}
            }, CALLER_IDLE_MS)
        }
        reset_idle()

        server.addEventListener("message", (event) => {
            reset_idle()

            if (typeof event.data === "string") {
                if (is_link_ping(event.data)) {
                    try {
                        server.send(LINK_PONG_PAYLOAD)
                    } catch {}
                    return
                }
                this.on_caller_text(conn, event.data)
                return
            }

            read_ws_bytes(event.data, (bytes) => this.on_caller_binary(conn, bytes))
        })

        server.addEventListener("close", () => {
            this.cleanup_caller(server, "Caller disconnected")
            try {
                server.close()
            } catch {}
        })

        server.addEventListener("error", () => {
            this.cleanup_caller(server, "Caller connection error")
            try {
                server.close()
            } catch {}
        })

        return new Response(null, { status: 101, webSocket: client })
    }

    public on_agent_message(token: string, msg: AgentFileMessage): void {
        const transfer = this.transfers.get(msg.transfer_id)
        if (!transfer || transfer.token !== token) return

        if (msg.type === "file:pull_meta" || msg.type === "transfer:credit") {
            this.reset_transfer_timeout(transfer)
            if (!send_json(transfer.caller_ws, msg)) {
                this.fail_transfer(transfer, "Caller connection closed", true, false)
            }
            return
        }

        // Terminal messages: file:pull_end, file:push_end, transfer:error
        this.remove_transfer(transfer)
        send_json(transfer.caller_ws, msg)
    }

    public relay_agent_binary(token: string, bytes: Uint8Array): void {
        const decoded = decode_transfer_frame(bytes)
        if (!decoded) return

        const transfer = this.transfers.get(decoded.transfer_id)
        if (!transfer || transfer.token !== token) return

        this.reset_transfer_timeout(transfer)
        if (transfer.caller_ws.readyState !== WebSocket.OPEN) {
            this.fail_transfer(transfer, "Caller connection closed", true, false)
            return
        }
        try {
            transfer.caller_ws.send(bytes)
        } catch {
            this.fail_transfer(transfer, "Caller connection closed", true, false)
        }
    }

    public stop_on_agent(token: string, ws: WebSocket): void {
        for (const transfer of this.transfers.values()) {
            if (transfer.token === token) {
                this.send(ws, {
                    type: "transfer:error",
                    transfer_id: transfer.transfer_id,
                    error: "Agent session ended"
                })
            }
        }
    }

    public abort_for_token(token: string, reason: string): void {
        for (const transfer of Array.from(this.transfers.values())) {
            if (transfer.token === token) {
                this.fail_transfer(transfer, reason, false, true)
            }
        }
    }

    private on_caller_text(conn: CallerFileConn, raw: string): void {
        let msg: CallerFileMessage
        try {
            msg = JSON.parse(raw) as CallerFileMessage
        } catch {
            return
        }
        if (!msg || typeof msg.type !== "string" || typeof msg.transfer_id !== "string") return

        if (msg.type === "file:pull_start" || msg.type === "file:push_start") {
            if (msg.transfer_id.length !== TRANSFER_ID_BYTES) {
                send_json(conn.ws, {
                    type: "transfer:error",
                    transfer_id: msg.transfer_id,
                    error: "Invalid transfer_id"
                } satisfies TransferErrorMessage)
                return
            }
            if (typeof msg.path !== "string" || msg.path.length === 0) {
                send_json(conn.ws, {
                    type: "transfer:error",
                    transfer_id: msg.transfer_id,
                    error: "Missing transfer path"
                } satisfies TransferErrorMessage)
                return
            }
            if (this.transfers.has(msg.transfer_id)) {
                send_json(conn.ws, {
                    type: "transfer:error",
                    transfer_id: msg.transfer_id,
                    error: "Duplicate transfer_id"
                } satisfies TransferErrorMessage)
                return
            }

            const agent_ws = this.get_open_ws(conn.token)
            if (!agent_ws) {
                send_json(conn.ws, {
                    type: "transfer:error",
                    transfer_id: msg.transfer_id,
                    error: "No agent connected for this token. Please start rexec-agent first."
                } satisfies TransferErrorMessage)
                return
            }

            const transfer: ActiveTransfer = {
                transfer_id: msg.transfer_id,
                token: conn.token,
                caller_ws: conn.ws,
                agent_ws
            }
            this.transfers.set(msg.transfer_id, transfer)
            conn.transfers.add(msg.transfer_id)
            this.reset_transfer_timeout(transfer)
            this.send(agent_ws, msg)
            return
        }

        const transfer = this.transfers.get(msg.transfer_id)
        if (!transfer || transfer.caller_ws !== conn.ws) return

        if (msg.type === "transfer:credit" || msg.type === "file:push_end") {
            this.reset_transfer_timeout(transfer)
            if (!send_json(transfer.agent_ws, msg)) {
                this.fail_transfer(transfer, "Agent file channel closed", false, true)
            }
            return
        }

        if (msg.type === "transfer:error") {
            this.remove_transfer(transfer)
            this.send(transfer.agent_ws, msg)
        }
    }

    private on_caller_binary(conn: CallerFileConn, bytes: Uint8Array): void {
        const decoded = decode_transfer_frame(bytes)
        if (!decoded) return

        const transfer = this.transfers.get(decoded.transfer_id)
        if (!transfer || transfer.caller_ws !== conn.ws) return

        this.reset_transfer_timeout(transfer)
        if (transfer.agent_ws.readyState !== WebSocket.OPEN) {
            this.fail_transfer(transfer, "Agent file channel closed", false, true)
            return
        }
        try {
            transfer.agent_ws.send(bytes)
        } catch {
            this.fail_transfer(transfer, "Agent file channel closed", false, true)
        }
    }

    private cleanup_caller(ws: WebSocket, reason: string): void {
        const conn = this.callers.get(ws)
        if (!conn) return
        this.callers.delete(ws)
        if (conn.idle_timer) {
            clearTimeout(conn.idle_timer)
            conn.idle_timer = null
        }

        for (const transfer_id of Array.from(conn.transfers)) {
            const transfer = this.transfers.get(transfer_id)
            if (transfer) {
                this.fail_transfer(transfer, reason, true, false)
            }
        }
        conn.transfers.clear()
    }

    private reset_transfer_timeout(transfer: ActiveTransfer): void {
        if (transfer.timeout_id) clearTimeout(transfer.timeout_id)
        transfer.timeout_id = setTimeout(() => {
            if (this.transfers.get(transfer.transfer_id) !== transfer) return
            this.fail_transfer(transfer, "Transfer timed out due to inactivity", true, true)
        }, TRANSFER_IDLE_TIMEOUT_MS)
    }

    private remove_transfer(transfer: ActiveTransfer): void {
        if (transfer.timeout_id) {
            clearTimeout(transfer.timeout_id)
            transfer.timeout_id = undefined
        }
        this.transfers.delete(transfer.transfer_id)
        this.callers.get(transfer.caller_ws)?.transfers.delete(transfer.transfer_id)
    }

    private fail_transfer(
        transfer: ActiveTransfer,
        error: string,
        notify_agent: boolean,
        notify_caller: boolean
    ): void {
        if (this.transfers.get(transfer.transfer_id) !== transfer) return
        this.remove_transfer(transfer)
        const err_msg: TransferErrorMessage = {
            type: "transfer:error",
            transfer_id: transfer.transfer_id,
            error
        }
        if (notify_agent) {
            this.send(transfer.agent_ws, err_msg)
        }
        if (notify_caller) {
            send_json(transfer.caller_ws, err_msg)
        }
    }
}

import {
    CreditWindow,
    TRANSFER_IDLE_TIMEOUT_MS,
    TRANSFER_MAX_CHUNK_BYTES,
    TRANSFER_WINDOW_BYTES,
    transfer_refill_threshold
} from "@core/file"
import type {
    FileMetadata,
    FilePullEndMessage,
    FilePullMetaMessage,
    FilePushEndMessage,
    FilePushResponse,
    HubToAgentMessage,
    TransferCreditMessage,
    TransferErrorMessage
} from "@core/protocol"
import { TRANSFER_ID_BYTES, decode_transfer_frame, encode_transfer_frame } from "@core/transport"
import { accepted_token, get_cors_headers } from "./utils"

interface ActivePull {
    token: string
    agent_ws: WebSocket
    writer: WritableStreamDefaultWriter<Uint8Array>
    resolve_meta: (meta: FileMetadata) => void
    reject_meta: (err: Error) => void
    meta_received: boolean
    ended: boolean
    aborted: boolean
    pending_credit_bytes: number
    refill_threshold: number
    timeout_id?: ReturnType<typeof setTimeout>
    write_queue: Promise<void>
    cleanup_signal?: () => void
}

interface ActivePush {
    token: string
    agent_ws: WebSocket
    credit: CreditWindow
    resolve_push: (result: { sha256?: string }) => void
    reject_push: (err: Error) => void
    timeout_id?: ReturnType<typeof setTimeout>
    aborted: boolean
    failure: Error | null
    cancel_reader?: (err: Error) => void
    cleanup_signal?: () => void
}

export class TransferRelay {
    private active_pulls: Map<string, ActivePull> = new Map()
    private active_pushes: Map<string, ActivePush> = new Map()

    public constructor(
        private readonly send: (ws: WebSocket, msg: HubToAgentMessage) => void,
        private readonly get_open_ws: (token: string) => WebSocket | undefined
    ) {}

    public on_agent_message(
        token: string,
        msg:
            | FilePullMetaMessage
            | FilePullEndMessage
            | FilePushEndMessage
            | TransferCreditMessage
            | TransferErrorMessage
    ): void {
        if (msg.type === "file:pull_meta") {
            const pull = this.active_pulls.get(msg.transfer_id)
            if (pull && pull.token === token && !pull.aborted) {
                pull.meta_received = true
                this.reset_pull_timeout(msg.transfer_id, pull)
                pull.resolve_meta(msg.meta)
            }
            return
        }

        if (msg.type === "file:pull_end") {
            const pull = this.active_pulls.get(msg.transfer_id)
            if (pull && pull.token === token && !pull.aborted) {
                pull.ended = true
                this.reset_pull_timeout(msg.transfer_id, pull)
                pull.write_queue = pull.write_queue.then(async () => {
                    if (pull.aborted) return
                    try {
                        await pull.writer.close()
                    } catch {
                        // Ignore if already closed or aborted
                    } finally {
                        this.cleanup_pull(msg.transfer_id, pull)
                    }
                })
            }
            return
        }

        if (msg.type === "transfer:credit") {
            const push = this.active_pushes.get(msg.transfer_id)
            if (push && push.token === token && !push.aborted) {
                this.reset_push_timeout(msg.transfer_id, push)
                push.credit.grant(msg.bytes)
            }
            return
        }

        if (msg.type === "file:push_end") {
            const push = this.active_pushes.get(msg.transfer_id)
            if (push && push.token === token && !push.aborted) {
                this.cleanup_push(msg.transfer_id, push)
                push.resolve_push({ sha256: msg.sha256 })
            }
            return
        }

        const pull = this.active_pulls.get(msg.transfer_id)
        if (pull && pull.token === token) {
            this.fail_pull(msg.transfer_id, new Error(msg.error), false)
        }
        const push = this.active_pushes.get(msg.transfer_id)
        if (push && push.token === token) {
            this.fail_push(msg.transfer_id, new Error(msg.error), false)
        }
    }

    public relay_agent_binary(token: string, bytes: Uint8Array): void {
        const decoded = decode_transfer_frame(bytes)
        if (!decoded) return

        const transfer_id = decoded.transfer_id
        const pull = this.active_pulls.get(transfer_id)
        if (!pull || pull.token !== token || pull.aborted || pull.ended) return

        const payload = decoded.payload
        const payload_bytes = payload.byteLength
        this.reset_pull_timeout(transfer_id, pull)

        pull.write_queue = pull.write_queue.then(async () => {
            if (pull.aborted) return
            try {
                await pull.writer.write(payload)
            } catch (err) {
                this.fail_pull(transfer_id, err instanceof Error ? err : new Error(String(err)), !pull.ended)
                return
            }
            if (pull.aborted) return
            this.reset_pull_timeout(transfer_id, pull)
            if (!pull.ended) {
                pull.pending_credit_bytes += payload_bytes
                if (pull.pending_credit_bytes >= pull.refill_threshold) {
                    const credit_bytes = pull.pending_credit_bytes
                    pull.pending_credit_bytes = 0
                    this.send(pull.agent_ws, {
                        type: "transfer:credit",
                        transfer_id,
                        bytes: credit_bytes
                    })
                }
            }
        })
    }

    public async handle_pull_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        const file_path = url.searchParams.get("path")
        if (!file_path) {
            return Response.json({ error: "Missing 'path' query parameter" }, { status: 400, headers })
        }

        const recursive = url.searchParams.get("recursive") === "1" || url.searchParams.get("recursive") === "true"

        const transfer_id = crypto.randomUUID().replace(/-/g, "").slice(0, TRANSFER_ID_BYTES)
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
        const writer = writable.getWriter()

        let resolve_meta!: (meta: FileMetadata) => void
        let reject_meta!: (err: Error) => void
        const meta_promise = new Promise<FileMetadata>((res, rej) => {
            resolve_meta = res
            reject_meta = rej
        })

        const pull: ActivePull = {
            token,
            agent_ws,
            writer,
            resolve_meta,
            reject_meta,
            meta_received: false,
            ended: false,
            aborted: false,
            pending_credit_bytes: 0,
            refill_threshold: transfer_refill_threshold(TRANSFER_WINDOW_BYTES),
            write_queue: Promise.resolve()
        }

        const on_abort = () => {
            this.fail_pull(transfer_id, new Error("Client aborted request"), !pull.ended)
        }
        request.signal.addEventListener("abort", on_abort, { once: true })
        pull.cleanup_signal = () => request.signal.removeEventListener("abort", on_abort)

        this.active_pulls.set(transfer_id, pull)
        this.reset_pull_timeout(transfer_id, pull)

        void writer.closed.catch((err: unknown) => {
            this.fail_pull(transfer_id, err instanceof Error ? err : new Error("Client closed stream"), !pull.ended)
        })

        this.send(agent_ws, {
            type: "file:pull_start",
            transfer_id,
            path: file_path,
            recursive,
            window_bytes: TRANSFER_WINDOW_BYTES
        })

        try {
            const meta = await meta_promise
            const resp_headers: Record<string, string> = {
                "Content-Type": "application/octet-stream",
                "X-File-Path": encodeURIComponent(meta.path),
                ...headers
            }
            if (meta.is_directory) {
                resp_headers["X-Is-Directory"] = "1"
            } else {
                resp_headers["Content-Length"] = String(meta.size)
                resp_headers["X-File-Size"] = String(meta.size)
            }
            return new Response(readable, {
                status: 200,
                headers: resp_headers
            })
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err))
            this.fail_pull(transfer_id, error, false)
            return Response.json({ error: error.message }, { status: 404, headers })
        }
    }

    public async handle_push_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        if (request.method !== "POST") {
            return new Response("Method Not Allowed", { status: 405, headers })
        }

        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        const file_path = url.searchParams.get("path")
        if (!file_path) {
            return Response.json({ error: "Missing 'path' query parameter" }, { status: 400, headers })
        }

        const recursive = url.searchParams.get("recursive") === "1" || url.searchParams.get("recursive") === "true"

        if (!request.body) {
            return Response.json({ error: "Missing request body" }, { status: 400, headers })
        }

        const size = Number(request.headers.get("Content-Length") || url.searchParams.get("size") || 0)
        const transfer_id = crypto.randomUUID().replace(/-/g, "").slice(0, TRANSFER_ID_BYTES)
        const reader = request.body.getReader()

        let resolve_push!: (result: { sha256?: string }) => void
        let reject_push!: (err: Error) => void
        const push_promise = new Promise<{ sha256?: string }>((res, rej) => {
            resolve_push = res
            reject_push = rej
        })
        // Prevent unhandled rejection if Agent or timeout rejects before the read loop finishes
        push_promise.catch(() => {})

        const push: ActivePush = {
            token,
            agent_ws,
            credit: new CreditWindow(TRANSFER_WINDOW_BYTES),
            resolve_push,
            reject_push,
            aborted: false,
            failure: null,
            cancel_reader: (err) => {
                reader.cancel(err).catch(() => {})
            }
        }

        const on_abort = () => {
            this.fail_push(transfer_id, new Error("Client aborted request"), true)
        }
        request.signal.addEventListener("abort", on_abort, { once: true })
        push.cleanup_signal = () => request.signal.removeEventListener("abort", on_abort)

        this.active_pushes.set(transfer_id, push)
        this.reset_push_timeout(transfer_id, push)

        this.send(agent_ws, {
            type: "file:push_start",
            transfer_id,
            path: file_path,
            size,
            recursive,
            window_bytes: TRANSFER_WINDOW_BYTES
        })

        try {
            while (true) {
                const { done, value } = await reader.read()
                if (push.failure) throw push.failure
                if (done) break
                if (value.byteLength === 0) continue

                this.reset_push_timeout(transfer_id, push)

                let offset = 0
                while (offset < value.byteLength) {
                    const remaining = value.byteLength - offset
                    const allowed = await push.credit.take(Math.min(remaining, TRANSFER_MAX_CHUNK_BYTES))
                    if (push.failure) throw push.failure
                    if (agent_ws.readyState !== WebSocket.OPEN) {
                        throw new Error("Agent file channel closed during push")
                    }

                    const slice =
                        offset === 0 && allowed === value.byteLength ? value : value.subarray(offset, offset + allowed)
                    agent_ws.send(encode_transfer_frame(transfer_id, slice))
                    offset += allowed
                }
            }

            if (push.failure) throw push.failure
            this.reset_push_timeout(transfer_id, push)
            this.send(agent_ws, {
                type: "file:push_end",
                transfer_id
            })

            const result = await push_promise
            const response_body: FilePushResponse = { status: "ok", size, sha256: result.sha256 }
            return Response.json(response_body, { headers })
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err))
            this.fail_push(transfer_id, error, true)
            reader.cancel(error).catch(() => {})
            return Response.json({ error: error.message }, { status: 500, headers })
        } finally {
            reader.releaseLock()
        }
    }

    public stop_on_agent(token: string, ws: WebSocket): void {
        for (const [transfer_id, pull] of this.active_pulls) {
            if (pull.token === token && !pull.ended) {
                this.send(ws, { type: "transfer:error", transfer_id, error: "Agent session ended" })
            }
        }
        for (const [transfer_id, push] of this.active_pushes) {
            if (push.token === token) {
                this.send(ws, { type: "transfer:error", transfer_id, error: "Agent session ended" })
            }
        }
    }

    public abort_for_token(token: string, reason: string): void {
        for (const [id, pull] of this.active_pulls) {
            if (pull.token === token && !pull.ended) {
                this.fail_pull(id, new Error(reason), false)
            }
        }
        for (const [id, push] of this.active_pushes) {
            if (push.token === token) {
                this.fail_push(id, new Error(reason), false)
            }
        }
    }

    private reset_pull_timeout(transfer_id: string, pull: ActivePull): void {
        if (pull.aborted) return
        if (pull.timeout_id) clearTimeout(pull.timeout_id)
        pull.timeout_id = setTimeout(() => {
            const reason = !pull.meta_received
                ? "Pull request timed out waiting for agent"
                : "Pull stream timed out due to inactivity"
            this.fail_pull(transfer_id, new Error(reason), !pull.ended)
        }, TRANSFER_IDLE_TIMEOUT_MS)
    }

    private cleanup_pull(transfer_id: string, pull: ActivePull): void {
        if (pull.timeout_id) {
            clearTimeout(pull.timeout_id)
            pull.timeout_id = undefined
        }
        pull.cleanup_signal?.()
        pull.cleanup_signal = undefined
        this.active_pulls.delete(transfer_id)
    }

    private fail_pull(transfer_id: string, err: Error, notify_agent: boolean): void {
        const pull = this.active_pulls.get(transfer_id)
        if (!pull || pull.aborted) return
        pull.aborted = true
        this.cleanup_pull(transfer_id, pull)
        if (notify_agent) {
            this.send(pull.agent_ws, { type: "transfer:error", transfer_id, error: err.message })
        }
        if (!pull.meta_received) {
            pull.reject_meta(err)
        } else {
            pull.writer.abort(err).catch(() => {})
        }
    }

    private reset_push_timeout(transfer_id: string, push: ActivePush): void {
        if (push.aborted) return
        if (push.timeout_id) clearTimeout(push.timeout_id)
        push.timeout_id = setTimeout(() => {
            this.fail_push(transfer_id, new Error("Push request timed out due to inactivity"), true)
        }, TRANSFER_IDLE_TIMEOUT_MS)
    }

    private cleanup_push(transfer_id: string, push: ActivePush): void {
        if (push.timeout_id) {
            clearTimeout(push.timeout_id)
            push.timeout_id = undefined
        }
        push.cleanup_signal?.()
        push.cleanup_signal = undefined
        this.active_pushes.delete(transfer_id)
    }

    private fail_push(transfer_id: string, err: Error, notify_agent: boolean): void {
        const push = this.active_pushes.get(transfer_id)
        if (!push || push.aborted) return
        push.aborted = true
        push.failure = err
        this.cleanup_push(transfer_id, push)
        push.credit.fail(err)
        push.cancel_reader?.(err)
        if (notify_agent) {
            this.send(push.agent_ws, { type: "transfer:error", transfer_id, error: err.message })
        }
        push.reject_push(err)
    }
}

import type {
    AgentTaskMessage,
    ApiErrorResponse,
    ExecDetachedResponse,
    ExecKillRequestPayload,
    ExecKillResponse,
    ExecRequestPayload,
    ExecTarget,
    HubToAgentMessage,
    MetricsResMessage,
    NodeMetrics,
    TaskKillRequestPayload,
    TaskKillResponse,
    TaskListResponse,
    TaskLogsCloseMessage,
    TaskLogsErrorMessage,
    TaskLogsOpenMessage,
    TaskStatusResponse,
    TaskWaitCloseMessage,
    TaskWaitErrorMessage,
    TaskWaitOpenMessage
} from "@core/protocol"
import { LINK_PONG_PAYLOAD, is_link_ping } from "@core/transport"
import { CALLER_IDLE_MS, accepted_token, get_cors_headers } from "./utils"

const RPC_TIMEOUT_MS = 15000

type CallerExecMessage = TaskLogsOpenMessage | TaskLogsCloseMessage | TaskWaitOpenMessage | TaskWaitCloseMessage

interface ActiveTask {
    token: string
    writer: WritableStreamDefaultWriter<Uint8Array>
    timeout_id?: ReturnType<typeof setTimeout>
    encoder: TextEncoder
    write_queue: Promise<void>
}

interface PendingRpc<T = unknown> {
    token: string
    resolve: (value: T) => void
    reject: (err: Error) => void
    timeout_id: ReturnType<typeof setTimeout>
}

interface ActiveWsLogStream {
    stream_id: string
    token: string
    caller_ws: WebSocket
    start_timeout_id?: ReturnType<typeof setTimeout>
}

interface ActiveWsWaitStream {
    req_id: string
    token: string
    caller_ws: WebSocket
    start_timeout_id?: ReturnType<typeof setTimeout>
}

interface CallerExecConn {
    token: string
    ws: WebSocket
    log_streams: Set<string>
    wait_reqs: Set<string>
    idle_timer: ReturnType<typeof setTimeout> | null
}

class TaskHttpError extends Error {
    public readonly status: number

    public constructor(message: string, status: number) {
        super(message)
        this.status = status
    }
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

function normalize_exec_target(body: ExecRequestPayload): ExecTarget | { error: string } {
    const has_cmd = body.cmd !== undefined
    const has_argv = body.argv !== undefined
    if (has_cmd && has_argv) {
        return { error: "Specify either 'cmd' or 'argv' in request body, not both" }
    }

    if (has_argv) {
        if (!Array.isArray(body.argv) || body.argv.length === 0 || !body.argv.every((arg) => typeof arg === "string")) {
            return { error: "Invalid 'argv' in request body (expected non-empty string array)" }
        }
        if (!body.argv[0]!.trim()) {
            return { error: "Invalid 'argv[0]' in request body (expected non-empty executable)" }
        }
        return { argv: body.argv }
    }

    if (typeof body.cmd !== "string" || !body.cmd.trim()) {
        return { error: "Missing 'cmd' or 'argv' in request body" }
    }

    return { cmd: body.cmd }
}

export class TaskRelay {
    private active_tasks: Map<string, ActiveTask> = new Map()
    private pending_rpcs: Map<string, PendingRpc> = new Map()
    private log_streams: Map<string, ActiveWsLogStream> = new Map()
    private wait_streams: Map<string, ActiveWsWaitStream> = new Map()
    private callers: Map<WebSocket, CallerExecConn> = new Map()

    public constructor(
        private readonly send: (ws: WebSocket, msg: HubToAgentMessage) => void,
        private readonly get_open_ws: (token: string) => WebSocket | undefined
    ) {}

    public get size(): number {
        return this.active_tasks.size
    }

    public count_for(token: string): number {
        let count = 0
        for (const task of this.active_tasks.values()) {
            if (task.token === token) count++
        }
        return count
    }

    public handle_ws(request: Request, url: URL): Response {
        if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
            return new Response("Expected WebSocket Upgrade", { status: 426, headers: get_cors_headers(request) })
        }

        const token = accepted_token(request, url)
        const pair = new WebSocketPair()
        const [client, server] = Object.values(pair)
        server.accept()

        const conn: CallerExecConn = {
            token,
            ws: server,
            log_streams: new Set(),
            wait_reqs: new Set(),
            idle_timer: null
        }
        this.callers.set(server, conn)

        const reset_idle = () => {
            if (conn.idle_timer) clearTimeout(conn.idle_timer)
            conn.idle_timer = setTimeout(() => {
                this.cleanup_caller(server)
                try {
                    server.close(1000, "Idle timeout")
                } catch {}
            }, CALLER_IDLE_MS)
        }
        reset_idle()

        server.addEventListener("message", (event) => {
            reset_idle()
            if (typeof event.data !== "string") return
            if (is_link_ping(event.data)) {
                try {
                    server.send(LINK_PONG_PAYLOAD)
                } catch {}
                return
            }
            this.on_caller_text(conn, event.data)
        })

        server.addEventListener("close", () => {
            this.cleanup_caller(server)
            try {
                server.close()
            } catch {}
        })

        server.addEventListener("error", () => {
            this.cleanup_caller(server)
            try {
                server.close()
            } catch {}
        })

        return new Response(null, { status: 101, webSocket: client })
    }

    public on_agent_message(token: string, msg: AgentTaskMessage | MetricsResMessage): void {
        if (msg.type === "task:chunk") {
            const task = this.active_tasks.get(msg.task_id)
            if (task && task.token === token) {
                const payload = JSON.stringify({ stream: msg.stream, data: msg.data })
                this.write_to_task(task, msg.task_id, `event: chunk\ndata: ${payload}\n\n`)
            }
            return
        }

        if (msg.type === "task:exit") {
            const task = this.active_tasks.get(msg.task_id)
            if (task && task.token === token) {
                if (task.timeout_id) clearTimeout(task.timeout_id)
                const payload = JSON.stringify({ code: msg.code, signal: msg.signal })
                task.write_queue = task.write_queue
                    .then(() => task.writer.write(task.encoder.encode(`event: exit\ndata: ${payload}\n\n`)))
                    .then(() => task.writer.close())
                    .catch(() => {})
                this.active_tasks.delete(msg.task_id)
            }
            return
        }

        if (msg.type === "task:started") {
            this.resolve_rpc(token, msg.task_id, {
                task_id: msg.task_id,
                task: msg.task
            } satisfies ExecDetachedResponse)
            return
        }

        if (msg.type === "task:start_error") {
            this.reject_rpc(token, msg.task_id, new TaskHttpError(msg.error, 500))
            return
        }

        if (msg.type === "metrics:res") {
            if (msg.metrics) {
                this.resolve_rpc(token, msg.req_id, msg.metrics)
            } else {
                this.reject_rpc(token, msg.req_id, new TaskHttpError(msg.error || "Metrics unavailable", 500))
            }
            return
        }

        if (msg.type === "task:list_res") {
            this.resolve_rpc(token, msg.req_id, { tasks: msg.tasks } satisfies TaskListResponse)
            return
        }

        if (msg.type === "task:status_res") {
            if (msg.task) {
                this.resolve_rpc(token, msg.req_id, { task: msg.task } satisfies TaskStatusResponse)
            } else {
                this.reject_rpc(token, msg.req_id, new TaskHttpError(msg.error || "Task not found", 404))
            }
            return
        }

        if (msg.type === "task:kill_res") {
            if (msg.killed) {
                this.resolve_rpc(token, msg.req_id, { status: "ok" } satisfies TaskKillResponse)
            } else {
                const status = msg.error === "Task has already exited" ? 409 : 404
                this.reject_rpc(token, msg.req_id, new TaskHttpError(msg.error || "Task not found", status))
            }
            return
        }

        if (msg.type === "task:logs_started") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.token === token) {
                if (stream.start_timeout_id) {
                    clearTimeout(stream.start_timeout_id)
                    stream.start_timeout_id = undefined
                }
                if (!send_json(stream.caller_ws, msg)) {
                    this.close_log_stream(msg.stream_id, true)
                }
            }
            return
        }

        if (msg.type === "task:logs_chunk") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.token === token) {
                if (!send_json(stream.caller_ws, msg)) {
                    this.close_log_stream(msg.stream_id, true)
                }
            }
            return
        }

        if (msg.type === "task:logs_end" || msg.type === "task:logs_error") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.token === token) {
                this.close_log_stream(msg.stream_id, false)
                send_json(stream.caller_ws, msg)
            }
            return
        }

        if (msg.type === "task:wait_started") {
            const stream = this.wait_streams.get(msg.req_id)
            if (stream && stream.token === token) {
                if (stream.start_timeout_id) {
                    clearTimeout(stream.start_timeout_id)
                    stream.start_timeout_id = undefined
                }
                if (!send_json(stream.caller_ws, msg)) {
                    this.close_wait_stream(msg.req_id, true)
                }
            }
            return
        }

        if (msg.type === "task:wait_res" || msg.type === "task:wait_error") {
            const stream = this.wait_streams.get(msg.req_id)
            if (stream && stream.token === token) {
                this.close_wait_stream(msg.req_id, false)
                send_json(stream.caller_ws, msg)
            }
        }
    }

    public async handle_exec_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        let body: ExecRequestPayload
        try {
            body = (await request.json()) as ExecRequestPayload
        } catch {
            return Response.json({ error: "Invalid JSON body" }, { status: 400, headers })
        }

        const target = normalize_exec_target(body)
        if ("error" in target) {
            return Response.json({ error: target.error }, { status: 400, headers })
        }

        const task_id = crypto.randomUUID()
        if (body.detach) {
            return this.handle_detached_exec(token, agent_ws, task_id, target, body, headers)
        }

        const timeout_ms = body.timeout_ms || 300000

        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
        const writer = writable.getWriter()
        const encoder = new TextEncoder()

        const timeout_id = setTimeout(() => {
            const task = this.active_tasks.get(task_id)
            if (!task) return
            const payload = JSON.stringify({ message: `Command timed out after ${timeout_ms}ms` })
            task.writer.write(task.encoder.encode(`event: error\ndata: ${payload}\n\n`)).catch(() => {})
            this.finish_task(task_id)
        }, timeout_ms)

        const task: ActiveTask = {
            token,
            writer,
            timeout_id,
            encoder,
            write_queue: Promise.resolve()
        }
        this.active_tasks.set(task_id, task)

        request.signal.addEventListener("abort", () => {
            this.finish_task(task_id)
        })

        this.write_to_task(task, task_id, `event: start\ndata: ${JSON.stringify({ task_id })}\n\n`)

        this.send(agent_ws, {
            type: "task:exec",
            task_id,
            ...target,
            cwd: body.cwd,
            env: body.env
        })

        return new Response(readable, {
            headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
                ...headers
            }
        })
    }

    private async handle_detached_exec(
        token: string,
        agent_ws: WebSocket,
        task_id: string,
        target: ExecTarget,
        body: ExecRequestPayload,
        headers: Record<string, string>
    ): Promise<Response> {
        const timeout_ms = body.timeout_ms && body.timeout_ms > 0 ? body.timeout_ms : undefined
        const pending = this.create_rpc<ExecDetachedResponse>(token, task_id)
        this.send(agent_ws, {
            type: "task:exec",
            task_id,
            ...target,
            cwd: body.cwd,
            env: body.env,
            detach: true,
            timeout_ms
        })

        try {
            const result = await pending
            return Response.json(result, { headers })
        } catch (err) {
            return this.error_response(err, headers)
        }
    }

    public async handle_kill_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        let body: ExecKillRequestPayload
        try {
            body = (await request.json()) as ExecKillRequestPayload
        } catch {
            const error_res: ApiErrorResponse = { error: "Invalid JSON body" }
            return Response.json(error_res, { status: 400, headers })
        }
        if (!body.task_id) {
            const error_res: ApiErrorResponse = { error: "Missing 'task_id' in request body" }
            return Response.json(error_res, { status: 400, headers })
        }
        const task = this.active_tasks.get(body.task_id)
        if (task && task.token !== token) {
            const error_res: ApiErrorResponse = { error: "Task not found" }
            return Response.json(error_res, { status: 404, headers })
        }
        this.finish_task(body.task_id)
        const success_res: ExecKillResponse = { status: "ok" }
        return Response.json(success_res, { headers })
    }

    public async handle_task_list_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        const req_id = crypto.randomUUID()
        const pending = this.create_rpc<TaskListResponse>(token, req_id)
        this.send(agent_ws, { type: "task:list_req", req_id })

        try {
            const result = await pending
            return Response.json(result, { headers })
        } catch (err) {
            return this.error_response(err, headers)
        }
    }

    public async handle_metrics_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        const req_id = crypto.randomUUID()
        const pending = this.create_rpc<NodeMetrics>(token, req_id)
        this.send(agent_ws, { type: "metrics:req", req_id })

        try {
            return Response.json(await pending, { headers })
        } catch (err) {
            return this.error_response(err, headers)
        }
    }

    public async handle_task_status_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        const task_id = url.searchParams.get("task_id")?.trim()
        if (!task_id) {
            return Response.json({ error: "Missing 'task_id' query parameter" }, { status: 400, headers })
        }

        const req_id = crypto.randomUUID()
        const pending = this.create_rpc<TaskStatusResponse>(token, req_id)
        this.send(agent_ws, { type: "task:status_req", req_id, task_id })

        try {
            const result = await pending
            return Response.json(result, { headers })
        } catch (err) {
            return this.error_response(err, headers)
        }
    }

    public async handle_task_kill_request(request: Request, url: URL): Promise<Response> {
        const headers = get_cors_headers(request)
        const token = accepted_token(request, url)
        const agent_ws = this.get_open_ws(token)
        if (!agent_ws) {
            return Response.json(
                { error: "No agent connected for this token. Please start rexec-agent first." },
                { status: 503, headers }
            )
        }

        let body: TaskKillRequestPayload
        try {
            body = (await request.json()) as TaskKillRequestPayload
        } catch {
            return Response.json({ error: "Invalid JSON body" }, { status: 400, headers })
        }

        if (!body.task_id) {
            return Response.json({ error: "Missing 'task_id' in request body" }, { status: 400, headers })
        }

        const req_id = crypto.randomUUID()
        const pending = this.create_rpc<TaskKillResponse>(token, req_id)
        this.send(agent_ws, {
            type: "task:kill",
            task_id: body.task_id,
            signal: body.signal,
            req_id
        })

        try {
            const result = await pending
            return Response.json(result, { headers })
        } catch (err) {
            return this.error_response(err, headers)
        }
    }

    public stop_on_agent(token: string, ws: WebSocket): void {
        for (const [task_id, task] of this.active_tasks) {
            if (task.token === token) {
                this.send(ws, { type: "task:kill", task_id, signal: "SIGTERM" })
            }
        }
    }

    public abort_for_token(token: string, reason: string): void {
        for (const [task_id, task] of this.active_tasks) {
            if (task.token === token) {
                if (task.timeout_id) clearTimeout(task.timeout_id)
                const payload = JSON.stringify({ message: reason })
                task.writer
                    .write(task.encoder.encode(`event: error\ndata: ${payload}\n\n`))
                    .then(() => task.writer.close())
                    .catch(() => {})
                this.active_tasks.delete(task_id)
            }
        }

        for (const [req_id, rpc] of this.pending_rpcs) {
            if (rpc.token === token) {
                clearTimeout(rpc.timeout_id)
                this.pending_rpcs.delete(req_id)
                rpc.reject(new TaskHttpError(reason, 503))
            }
        }

        for (const [stream_id, stream] of Array.from(this.log_streams)) {
            if (stream.token === token) {
                this.close_log_stream(stream_id, false)
                send_json(stream.caller_ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: reason
                } satisfies TaskLogsErrorMessage)
            }
        }

        for (const [req_id, stream] of Array.from(this.wait_streams)) {
            if (stream.token === token) {
                this.close_wait_stream(req_id, false)
                send_json(stream.caller_ws, {
                    type: "task:wait_error",
                    req_id,
                    error: reason
                } satisfies TaskWaitErrorMessage)
            }
        }
    }

    private on_caller_text(conn: CallerExecConn, raw: string): void {
        let msg: CallerExecMessage
        try {
            msg = JSON.parse(raw) as CallerExecMessage
        } catch {
            return
        }
        if (!msg || typeof msg.type !== "string") return

        if (msg.type === "task:logs_open") {
            const stream_id = typeof msg.stream_id === "string" ? msg.stream_id.trim() : ""
            const task_id = typeof msg.task_id === "string" ? msg.task_id.trim() : ""
            if (!stream_id || !task_id) {
                send_json(conn.ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: "Missing 'stream_id' or 'task_id'"
                } satisfies TaskLogsErrorMessage)
                return
            }
            if (msg.offset !== undefined && (!Number.isInteger(msg.offset) || msg.offset < 0)) {
                send_json(conn.ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: "Invalid 'offset' parameter"
                } satisfies TaskLogsErrorMessage)
                return
            }
            if (msg.tail !== undefined && (!Number.isInteger(msg.tail) || msg.tail < 0)) {
                send_json(conn.ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: "Invalid 'tail' parameter"
                } satisfies TaskLogsErrorMessage)
                return
            }
            if (this.log_streams.has(stream_id)) {
                send_json(conn.ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: "Duplicate stream_id"
                } satisfies TaskLogsErrorMessage)
                return
            }

            const agent_ws = this.get_open_ws(conn.token)
            if (!agent_ws) {
                send_json(conn.ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: "No agent connected for this token. Please start rexec-agent first."
                } satisfies TaskLogsErrorMessage)
                return
            }

            const start_timeout_id = setTimeout(() => {
                const existing = this.log_streams.get(stream_id)
                if (!existing) return
                this.close_log_stream(stream_id, true)
                send_json(conn.ws, {
                    type: "task:logs_error",
                    stream_id,
                    error: "Timed out waiting for agent response"
                } satisfies TaskLogsErrorMessage)
            }, RPC_TIMEOUT_MS)

            this.log_streams.set(stream_id, {
                stream_id,
                token: conn.token,
                caller_ws: conn.ws,
                start_timeout_id
            })
            conn.log_streams.add(stream_id)

            this.send(agent_ws, {
                type: "task:logs_open",
                stream_id,
                task_id,
                offset: msg.offset,
                tail: msg.tail,
                follow: Boolean(msg.follow)
            })
            return
        }

        if (msg.type === "task:logs_close") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.caller_ws === conn.ws) {
                this.close_log_stream(msg.stream_id, true)
            }
            return
        }

        if (msg.type === "task:wait_open") {
            const req_id = typeof msg.req_id === "string" ? msg.req_id.trim() : ""
            const task_id = typeof msg.task_id === "string" ? msg.task_id.trim() : ""
            if (!req_id || !task_id) {
                send_json(conn.ws, {
                    type: "task:wait_error",
                    req_id,
                    error: "Missing 'req_id' or 'task_id'"
                } satisfies TaskWaitErrorMessage)
                return
            }
            if (this.wait_streams.has(req_id)) {
                send_json(conn.ws, {
                    type: "task:wait_error",
                    req_id,
                    error: "Duplicate req_id"
                } satisfies TaskWaitErrorMessage)
                return
            }

            const agent_ws = this.get_open_ws(conn.token)
            if (!agent_ws) {
                send_json(conn.ws, {
                    type: "task:wait_error",
                    req_id,
                    error: "No agent connected for this token. Please start rexec-agent first."
                } satisfies TaskWaitErrorMessage)
                return
            }

            const start_timeout_id = setTimeout(() => {
                const existing = this.wait_streams.get(req_id)
                if (!existing) return
                this.close_wait_stream(req_id, true)
                send_json(conn.ws, {
                    type: "task:wait_error",
                    req_id,
                    error: "Timed out waiting for agent response"
                } satisfies TaskWaitErrorMessage)
            }, RPC_TIMEOUT_MS)

            this.wait_streams.set(req_id, {
                req_id,
                token: conn.token,
                caller_ws: conn.ws,
                start_timeout_id
            })
            conn.wait_reqs.add(req_id)

            this.send(agent_ws, {
                type: "task:wait_open",
                req_id,
                task_id
            })
            return
        }

        if (msg.type === "task:wait_close") {
            const stream = this.wait_streams.get(msg.req_id)
            if (stream && stream.caller_ws === conn.ws) {
                this.close_wait_stream(msg.req_id, true)
            }
        }
    }

    private cleanup_caller(ws: WebSocket): void {
        const conn = this.callers.get(ws)
        if (!conn) return
        this.callers.delete(ws)
        if (conn.idle_timer) {
            clearTimeout(conn.idle_timer)
            conn.idle_timer = null
        }

        for (const stream_id of Array.from(conn.log_streams)) {
            this.close_log_stream(stream_id, true)
        }
        conn.log_streams.clear()

        for (const req_id of Array.from(conn.wait_reqs)) {
            this.close_wait_stream(req_id, true)
        }
        conn.wait_reqs.clear()
    }

    private close_log_stream(stream_id: string, notify_agent: boolean): void {
        const stream = this.log_streams.get(stream_id)
        if (!stream) return
        if (stream.start_timeout_id) {
            clearTimeout(stream.start_timeout_id)
            stream.start_timeout_id = undefined
        }
        this.log_streams.delete(stream_id)
        this.callers.get(stream.caller_ws)?.log_streams.delete(stream_id)
        if (notify_agent) {
            const agent_ws = this.get_open_ws(stream.token)
            if (agent_ws) {
                this.send(agent_ws, { type: "task:logs_close", stream_id })
            }
        }
    }

    private close_wait_stream(req_id: string, notify_agent: boolean): void {
        const stream = this.wait_streams.get(req_id)
        if (!stream) return
        if (stream.start_timeout_id) {
            clearTimeout(stream.start_timeout_id)
            stream.start_timeout_id = undefined
        }
        this.wait_streams.delete(req_id)
        this.callers.get(stream.caller_ws)?.wait_reqs.delete(req_id)
        if (notify_agent) {
            const agent_ws = this.get_open_ws(stream.token)
            if (agent_ws) {
                this.send(agent_ws, { type: "task:wait_close", req_id })
            }
        }
    }

    private create_rpc<T>(token: string, key: string): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const timeout_id = setTimeout(() => {
                this.pending_rpcs.delete(key)
                reject(new TaskHttpError("Timed out waiting for agent response", 504))
            }, RPC_TIMEOUT_MS)

            this.pending_rpcs.set(key, {
                token,
                resolve: resolve as (value: unknown) => void,
                reject,
                timeout_id
            })
        })
    }

    private resolve_rpc(token: string, key: string, value: unknown): void {
        const rpc = this.pending_rpcs.get(key)
        if (!rpc || rpc.token !== token) return
        clearTimeout(rpc.timeout_id)
        this.pending_rpcs.delete(key)
        rpc.resolve(value)
    }

    private reject_rpc(token: string, key: string, err: Error): void {
        const rpc = this.pending_rpcs.get(key)
        if (!rpc || rpc.token !== token) return
        clearTimeout(rpc.timeout_id)
        this.pending_rpcs.delete(key)
        rpc.reject(err)
    }

    private error_response(err: unknown, headers: Record<string, string>): Response {
        const status = err instanceof TaskHttpError ? err.status : 500
        const message = err instanceof Error ? err.message : String(err)
        const error_res: ApiErrorResponse = { error: message }
        return Response.json(error_res, { status, headers })
    }

    private finish_task(task_id: string): void {
        const task = this.active_tasks.get(task_id)
        if (!task) return
        if (task.timeout_id) clearTimeout(task.timeout_id)
        this.active_tasks.delete(task_id)
        const agent_ws = this.get_open_ws(task.token)
        if (agent_ws) this.send(agent_ws, { type: "task:kill", task_id, signal: "SIGTERM" })
        task.writer.close().catch(() => {})
    }

    private write_to_task(task: ActiveTask, task_id: string, text: string): void {
        task.write_queue = task.write_queue
            .then(() => task.writer.write(task.encoder.encode(text)))
            .catch(() => {
                this.finish_task(task_id)
            })
    }
}

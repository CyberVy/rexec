import type {
    AgentTaskMessage,
    MetricsResMessage,
    NodeMetrics,
    ApiErrorResponse,
    ExecDetachedResponse,
    ExecKillRequestPayload,
    ExecKillResponse,
    ExecRequestPayload,
    HubToAgentMessage,
    TaskKillRequestPayload,
    TaskKillResponse,
    TaskListResponse,
    TaskStatusResponse
} from "@core/protocol"
import { accepted_token, get_cors_headers } from "./utils"

const RPC_TIMEOUT_MS = 15000
const SSE_KEEPALIVE_MS = 20000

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

interface ActiveLogStream {
    token: string
    writer: WritableStreamDefaultWriter<Uint8Array>
    encoder: TextEncoder
    write_queue: Promise<void>
    started: boolean
    resolve_start: () => void
    reject_start: (err: Error) => void
    start_timeout_id?: ReturnType<typeof setTimeout>
    keepalive_id?: ReturnType<typeof setInterval>
}

interface ActiveWaitStream {
    token: string
    writer: WritableStreamDefaultWriter<Uint8Array>
    encoder: TextEncoder
    write_queue: Promise<void>
    started: boolean
    resolve_start: () => void
    reject_start: (err: Error) => void
    start_timeout_id?: ReturnType<typeof setTimeout>
    keepalive_id?: ReturnType<typeof setInterval>
}

class TaskHttpError extends Error {
    public readonly status: number

    public constructor(message: string, status: number) {
        super(message)
        this.status = status
    }
}

export class TaskRelay {
    private active_tasks: Map<string, ActiveTask> = new Map()
    private pending_rpcs: Map<string, PendingRpc> = new Map()
    private log_streams: Map<string, ActiveLogStream> = new Map()
    private wait_streams: Map<string, ActiveWaitStream> = new Map()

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
            if (stream && stream.token === token && !stream.started) {
                if (stream.start_timeout_id) clearTimeout(stream.start_timeout_id)
                stream.start_timeout_id = undefined
                stream.started = true
                const payload = JSON.stringify({ offset: msg.offset, truncated: msg.truncated })
                this.write_to_log_stream(stream, msg.stream_id, `event: start\ndata: ${payload}\n\n`)
                stream.resolve_start()
            }
            return
        }

        if (msg.type === "task:logs_chunk") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.token === token) {
                const payload = JSON.stringify({ stream: msg.stream, data: msg.data, offset: msg.offset })
                this.write_to_log_stream(stream, msg.stream_id, `event: chunk\ndata: ${payload}\n\n`)
            }
            return
        }

        if (msg.type === "task:logs_end") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.token === token) {
                this.clear_log_stream_timers(stream)
                this.log_streams.delete(msg.stream_id)
                const payload = JSON.stringify({
                    offset: msg.offset,
                    status: msg.status,
                    exit_code: msg.exit_code,
                    signal: msg.signal,
                    truncated: msg.truncated
                })
                stream.write_queue = stream.write_queue
                    .then(() => stream.writer.write(stream.encoder.encode(`event: done\ndata: ${payload}\n\n`)))
                    .then(() => stream.writer.close())
                    .catch(() => {})
            }
            return
        }

        if (msg.type === "task:logs_error") {
            const stream = this.log_streams.get(msg.stream_id)
            if (stream && stream.token === token) {
                this.clear_log_stream_timers(stream)
                this.log_streams.delete(msg.stream_id)
                if (!stream.started) {
                    const status = msg.error === "Task not found" ? 404 : 400
                    stream.reject_start(new TaskHttpError(msg.error, status))
                    stream.writer.close().catch(() => {})
                } else {
                    const payload = JSON.stringify({ message: msg.error })
                    stream.write_queue = stream.write_queue
                        .then(() => stream.writer.write(stream.encoder.encode(`event: error\ndata: ${payload}\n\n`)))
                        .then(() => stream.writer.close())
                        .catch(() => {})
                }
            }
            return
        }

        if (msg.type === "task:wait_started") {
            const stream = this.wait_streams.get(msg.req_id)
            if (stream && stream.token === token && !stream.started) {
                if (stream.start_timeout_id) clearTimeout(stream.start_timeout_id)
                stream.start_timeout_id = undefined
                stream.started = true
                stream.resolve_start()
            }
            return
        }

        if (msg.type === "task:wait_res") {
            const stream = this.wait_streams.get(msg.req_id)
            if (stream && stream.token === token) {
                this.clear_wait_stream_timers(stream)
                this.wait_streams.delete(msg.req_id)
                const payload = JSON.stringify({ code: msg.code, signal: msg.signal })
                stream.write_queue = stream.write_queue
                    .then(() => stream.writer.write(stream.encoder.encode(`event: exit\ndata: ${payload}\n\n`)))
                    .then(() => stream.writer.close())
                    .catch(() => {})
            }
            return
        }

        if (msg.type === "task:wait_error") {
            const stream = this.wait_streams.get(msg.req_id)
            if (stream && stream.token === token) {
                this.clear_wait_stream_timers(stream)
                this.wait_streams.delete(msg.req_id)
                if (!stream.started) {
                    const status = msg.error === "Task not found" ? 404 : 400
                    stream.reject_start(new TaskHttpError(msg.error, status))
                    stream.writer.close().catch(() => {})
                } else {
                    const payload = JSON.stringify({ message: msg.error })
                    stream.write_queue = stream.write_queue
                        .then(() => stream.writer.write(stream.encoder.encode(`event: error\ndata: ${payload}\n\n`)))
                        .then(() => stream.writer.close())
                        .catch(() => {})
                }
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

        if (!body.cmd) {
            return Response.json({ error: "Missing 'cmd' in request body" }, { status: 400, headers })
        }

        const task_id = crypto.randomUUID()
        if (body.detach) {
            return this.handle_detached_exec(token, agent_ws, task_id, body, headers)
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
            cmd: body.cmd,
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
        body: ExecRequestPayload,
        headers: Record<string, string>
    ): Promise<Response> {
        const timeout_ms = body.timeout_ms && body.timeout_ms > 0 ? body.timeout_ms : undefined
        const pending = this.create_rpc<ExecDetachedResponse>(token, task_id)
        this.send(agent_ws, {
            type: "task:exec",
            task_id,
            cmd: body.cmd,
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

    public async handle_task_logs_request(request: Request, url: URL): Promise<Response> {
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

        const raw_offset = url.searchParams.get("offset")
        const raw_tail = url.searchParams.get("tail")
        const follow_param = url.searchParams.get("follow")
        const follow = follow_param === "1" || follow_param === "true"

        let offset: number | undefined
        if (raw_offset !== null && raw_offset !== "") {
            const parsed = Number(raw_offset)
            if (!Number.isInteger(parsed) || parsed < 0) {
                return Response.json({ error: "Invalid 'offset' query parameter" }, { status: 400, headers })
            }
            offset = parsed
        }

        let tail: number | undefined
        if (raw_tail !== null && raw_tail !== "") {
            const parsed = Number(raw_tail)
            if (!Number.isInteger(parsed) || parsed < 0) {
                return Response.json({ error: "Invalid 'tail' query parameter" }, { status: 400, headers })
            }
            tail = parsed
        }

        const stream_id = crypto.randomUUID()
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
        const writer = writable.getWriter()
        const encoder = new TextEncoder()

        let resolve_start!: () => void
        let reject_start!: (err: Error) => void
        const start_promise = new Promise<void>((resolve, reject) => {
            resolve_start = resolve
            reject_start = reject
        })

        const start_timeout_id = setTimeout(() => {
            const existing = this.log_streams.get(stream_id)
            if (!existing || existing.started) return
            this.close_log_stream(stream_id)
            reject_start(new TaskHttpError("Timed out waiting for agent response", 504))
        }, RPC_TIMEOUT_MS)

        const stream: ActiveLogStream = {
            token,
            writer,
            encoder,
            write_queue: Promise.resolve(),
            started: false,
            resolve_start,
            reject_start,
            start_timeout_id
        }
        this.log_streams.set(stream_id, stream)

        request.signal.addEventListener("abort", () => {
            this.close_log_stream(stream_id)
        })

        this.send(agent_ws, {
            type: "task:logs_open",
            stream_id,
            task_id,
            offset,
            tail,
            follow
        })

        try {
            await start_promise
        } catch (err) {
            return this.error_response(err, headers)
        }

        if (follow && this.log_streams.has(stream_id)) {
            stream.keepalive_id = setInterval(() => {
                if (!this.log_streams.has(stream_id)) return
                this.write_to_log_stream(stream, stream_id, ": ping\n\n")
            }, SSE_KEEPALIVE_MS)
        }

        return new Response(readable, {
            headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
                ...headers
            }
        })
    }

    public async handle_task_wait_request(request: Request, url: URL): Promise<Response> {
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
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
        const writer = writable.getWriter()
        const encoder = new TextEncoder()

        let resolve_start!: () => void
        let reject_start!: (err: Error) => void
        const start_promise = new Promise<void>((resolve, reject) => {
            resolve_start = resolve
            reject_start = reject
        })

        const start_timeout_id = setTimeout(() => {
            const existing = this.wait_streams.get(req_id)
            if (!existing || existing.started) return
            this.close_wait_stream(req_id)
            reject_start(new TaskHttpError("Timed out waiting for agent response", 504))
        }, RPC_TIMEOUT_MS)

        const stream: ActiveWaitStream = {
            token,
            writer,
            encoder,
            write_queue: Promise.resolve(),
            started: false,
            resolve_start,
            reject_start,
            start_timeout_id
        }
        this.wait_streams.set(req_id, stream)

        request.signal.addEventListener("abort", () => {
            this.close_wait_stream(req_id)
        })

        this.send(agent_ws, {
            type: "task:wait_open",
            req_id,
            task_id
        })

        try {
            await start_promise
        } catch (err) {
            return this.error_response(err, headers)
        }

        if (this.wait_streams.has(req_id)) {
            stream.keepalive_id = setInterval(() => {
                if (!this.wait_streams.has(req_id)) return
                stream.write_queue = stream.write_queue
                    .then(() => stream.writer.write(stream.encoder.encode(": ping\n\n")))
                    .catch(() => {
                        this.close_wait_stream(req_id)
                    })
            }, SSE_KEEPALIVE_MS)
        }

        return new Response(readable, {
            headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
                ...headers
            }
        })
    }

    public stop_on_agent(token: string, ws: WebSocket): void {
        for (const task_id of this.active_tasks.keys()) {
            const task = this.active_tasks.get(task_id)
            if (task && task.token === token) {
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

        for (const [stream_id, stream] of this.log_streams) {
            if (stream.token === token) {
                this.clear_log_stream_timers(stream)
                this.log_streams.delete(stream_id)
                if (!stream.started) {
                    stream.reject_start(new TaskHttpError(reason, 503))
                    stream.writer.close().catch(() => {})
                } else {
                    const payload = JSON.stringify({ message: reason })
                    stream.write_queue = stream.write_queue
                        .then(() => stream.writer.write(stream.encoder.encode(`event: error\ndata: ${payload}\n\n`)))
                        .then(() => stream.writer.close())
                        .catch(() => {})
                }
            }
        }

        for (const [req_id, stream] of this.wait_streams) {
            if (stream.token === token) {
                this.clear_wait_stream_timers(stream)
                this.wait_streams.delete(req_id)
                if (!stream.started) {
                    stream.reject_start(new TaskHttpError(reason, 503))
                    stream.writer.close().catch(() => {})
                } else {
                    const payload = JSON.stringify({ message: reason })
                    stream.write_queue = stream.write_queue
                        .then(() => stream.writer.write(stream.encoder.encode(`event: error\ndata: ${payload}\n\n`)))
                        .then(() => stream.writer.close())
                        .catch(() => {})
                }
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

    private clear_log_stream_timers(stream: ActiveLogStream): void {
        if (stream.start_timeout_id) {
            clearTimeout(stream.start_timeout_id)
            stream.start_timeout_id = undefined
        }
        if (stream.keepalive_id) {
            clearInterval(stream.keepalive_id)
            stream.keepalive_id = undefined
        }
    }

    private clear_wait_stream_timers(stream: ActiveWaitStream): void {
        if (stream.start_timeout_id) {
            clearTimeout(stream.start_timeout_id)
            stream.start_timeout_id = undefined
        }
        if (stream.keepalive_id) {
            clearInterval(stream.keepalive_id)
            stream.keepalive_id = undefined
        }
    }

    private close_log_stream(stream_id: string): void {
        const stream = this.log_streams.get(stream_id)
        if (!stream) return
        this.clear_log_stream_timers(stream)
        this.log_streams.delete(stream_id)
        const agent_ws = this.get_open_ws(stream.token)
        if (agent_ws) {
            this.send(agent_ws, { type: "task:logs_close", stream_id })
        }
        stream.writer.close().catch(() => {})
    }

    private close_wait_stream(req_id: string): void {
        const stream = this.wait_streams.get(req_id)
        if (!stream) return
        this.clear_wait_stream_timers(stream)
        this.wait_streams.delete(req_id)
        const agent_ws = this.get_open_ws(stream.token)
        if (agent_ws) {
            this.send(agent_ws, { type: "task:wait_close", req_id })
        }
        stream.writer.close().catch(() => {})
    }

    private write_to_log_stream(stream: ActiveLogStream, stream_id: string, text: string): void {
        stream.write_queue = stream.write_queue
            .then(() => stream.writer.write(stream.encoder.encode(text)))
            .catch(() => {
                this.close_log_stream(stream_id)
            })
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

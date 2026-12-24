import {
    HUB_ROUTES,
    type ExecDetachedResponse,
    type ExecRequestPayload,
    type StreamType,
    type TaskInfo,
    type TaskKillRequestPayload,
    type TaskListResponse,
    type TaskLogsChunkMessage,
    type TaskLogsCloseMessage,
    type TaskLogsDoneEvent,
    type TaskLogsEndMessage,
    type TaskLogsErrorMessage,
    type TaskLogsOpenMessage,
    type TaskLogsStartedMessage,
    type TaskStatusResponse,
    type TaskWaitCloseMessage,
    type TaskWaitErrorMessage,
    type TaskWaitExitEvent,
    type TaskWaitOpenMessage,
    type TaskWaitResMessage,
    type TaskWaitStartedMessage
} from "@core/protocol"
import { WsClient, build_ws_url } from "@core/transport"
import type { ExecDetachedOptions, TaskLogsOptions } from "./types"

const INITIAL_RETRY_DELAY_MS = 300
const MAX_RETRY_DELAY_MS = 2000
const WS_PING_INTERVAL_MS = 20_000
const WS_IDLE_TIMEOUT_MS = WS_PING_INTERVAL_MS * 3
const WS_CONNECT_TIMEOUT_MS = 10_000

type TaskWsMessage =
    | TaskLogsStartedMessage
    | TaskLogsChunkMessage
    | TaskLogsEndMessage
    | TaskLogsErrorMessage
    | TaskWaitStartedMessage
    | TaskWaitResMessage
    | TaskWaitErrorMessage

export class TaskRequestError extends Error {
    public readonly status: number

    public constructor(message: string, status: number) {
        super(message)
        this.name = "TaskRequestError"
        this.status = status
    }
}

function classify_task_ws_error(message: string): Error {
    if (message === "Task not found") {
        return new TaskRequestError(message, 404)
    }
    if (message.startsWith("Invalid ") || message.startsWith("Missing ")) {
        return new TaskRequestError(message, 400)
    }
    return new Error(message || "Task stream error")
}

async function read_error_message(res: Response): Promise<string> {
    const text = await res.text()
    try {
        const parsed = JSON.parse(text) as { error?: string }
        if (typeof parsed.error === "string" && parsed.error.length > 0) {
            return parsed.error
        }
    } catch {
        // Fallback to raw text.
    }
    return text || `HTTP ${res.status} ${res.statusText}`
}

function make_abort_error(signal?: AbortSignal): Error {
    return signal?.reason instanceof Error ? signal.reason : new Error("Aborted")
}

async function sleep_abortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        throw make_abort_error(signal)
    }
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", on_abort)
            resolve()
        }, ms)
        const on_abort = () => {
            clearTimeout(timer)
            reject(make_abort_error(signal))
        }
        signal?.addEventListener("abort", on_abort, { once: true })
    })
}

export async function start_detached_task(
    hub_url: string,
    token: string,
    options: ExecDetachedOptions
): Promise<TaskInfo> {
    const url = new URL(hub_url)
    url.pathname = HUB_ROUTES.EXEC.path

    const payload: ExecRequestPayload = {
        cmd: options.cmd,
        cwd: options.cwd,
        env: options.env,
        detach: true,
        timeout_ms: options.timeout_ms && options.timeout_ms > 0 ? options.timeout_ms : undefined
    }

    const res = await fetch(url.toString(), {
        method: HUB_ROUTES.EXEC.method,
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: options.signal
    })

    if (!res.ok) {
        throw new TaskRequestError(await read_error_message(res), res.status)
    }

    const data = (await res.json()) as ExecDetachedResponse
    return data.task
}

export async function list_tasks(hub_url: string, token: string, signal?: AbortSignal): Promise<TaskInfo[]> {
    const url = new URL(hub_url)
    url.pathname = HUB_ROUTES.TASK_LIST.path

    const res = await fetch(url.toString(), {
        method: HUB_ROUTES.TASK_LIST.method,
        headers: { Authorization: `Bearer ${token}` },
        signal
    })

    if (!res.ok) {
        throw new TaskRequestError(await read_error_message(res), res.status)
    }

    const data = (await res.json()) as TaskListResponse
    return data.tasks
}

export async function get_task_status(
    hub_url: string,
    token: string,
    task_id: string,
    signal?: AbortSignal
): Promise<TaskInfo> {
    const url = new URL(hub_url)
    url.pathname = HUB_ROUTES.TASK_STATUS.path
    url.searchParams.set("task_id", task_id)

    const res = await fetch(url.toString(), {
        method: HUB_ROUTES.TASK_STATUS.method,
        headers: { Authorization: `Bearer ${token}` },
        signal
    })

    if (!res.ok) {
        throw new TaskRequestError(await read_error_message(res), res.status)
    }

    const data = (await res.json()) as TaskStatusResponse
    return data.task
}

export async function kill_task(
    hub_url: string,
    token: string,
    task_id: string,
    options?: { signal?: string; abort_signal?: AbortSignal }
): Promise<void> {
    const url = new URL(hub_url)
    url.pathname = HUB_ROUTES.TASK_KILL.path

    const payload: TaskKillRequestPayload = {
        task_id,
        signal: options?.signal
    }

    const res = await fetch(url.toString(), {
        method: HUB_ROUTES.TASK_KILL.method,
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: options?.abort_signal
    })

    if (!res.ok) {
        throw new TaskRequestError(await read_error_message(res), res.status)
    }
}

export async function stream_task_logs(
    hub_url: string,
    token: string,
    task_id: string,
    options?: TaskLogsOptions,
    on_chunk?: (stream: StreamType, data: string, offset: number) => void
): Promise<TaskLogsDoneEvent> {
    const follow = Boolean(options?.follow)
    let cursor: number | undefined = options?.offset
    let retry_delay = INITIAL_RETRY_DELAY_MS

    while (true) {
        if (options?.signal?.aborted) {
            throw make_abort_error(options.signal)
        }

        try {
            const done = await run_task_logs_attempt(
                hub_url,
                token,
                task_id,
                {
                    offset: cursor,
                    tail: cursor === undefined ? options?.tail : undefined,
                    follow,
                    signal: options?.signal
                },
                (offset) => {
                    retry_delay = INITIAL_RETRY_DELAY_MS
                    cursor = offset
                },
                (stream, data, offset) => {
                    cursor = offset
                    on_chunk?.(stream, data, offset)
                }
            )
            cursor = done.offset
            return done
        } catch (err) {
            if (options?.signal?.aborted || !follow) {
                throw err
            }
            if (err instanceof TaskRequestError && err.status >= 400 && err.status < 500) {
                throw err
            }
        }

        await sleep_abortable(retry_delay, options?.signal)
        retry_delay = Math.min(MAX_RETRY_DELAY_MS, Math.floor(retry_delay * 1.5))
    }
}

async function run_task_logs_attempt(
    hub_url: string,
    token: string,
    task_id: string,
    options: TaskLogsOptions,
    on_started: (offset: number) => void,
    on_chunk: (stream: StreamType, data: string, offset: number) => void
): Promise<TaskLogsDoneEvent> {
    const stream_id = crypto.randomUUID()
    let settled = false
    let resolve_done!: (event: TaskLogsDoneEvent) => void
    let reject_done!: (err: Error) => void
    const done_promise = new Promise<TaskLogsDoneEvent>((resolve, reject) => {
        resolve_done = resolve
        reject_done = reject
    })
    done_promise.catch(() => {})

    const finish_ok = (event: TaskLogsDoneEvent): void => {
        if (settled) return
        settled = true
        options.signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Task logs done")
        resolve_done(event)
    }

    const fail = (err: Error): void => {
        if (settled) return
        settled = true
        options.signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Task logs failed")
        reject_done(err)
    }

    const on_abort = () => {
        if (ws.is_open) {
            ws.send_json({ type: "task:logs_close", stream_id } satisfies TaskLogsCloseMessage)
        }
        fail(make_abort_error(options.signal))
    }

    const ws = new WsClient({
        url: build_ws_url(hub_url, HUB_ROUTES.WS_EXEC.path, token),
        reconnect: false,
        ping_interval_ms: WS_PING_INTERVAL_MS,
        idle_timeout_ms: WS_IDLE_TIMEOUT_MS,
        connect_timeout_ms: WS_CONNECT_TIMEOUT_MS,
        on_message: (raw) => {
            if (settled) return
            let msg: TaskWsMessage
            try {
                msg = JSON.parse(raw) as TaskWsMessage
            } catch {
                return
            }

            if (msg.type === "task:logs_started" && msg.stream_id === stream_id) {
                on_started(msg.offset)
                return
            }

            if (msg.type === "task:logs_chunk" && msg.stream_id === stream_id) {
                on_chunk(msg.stream, msg.data, msg.offset)
                return
            }

            if (msg.type === "task:logs_end" && msg.stream_id === stream_id) {
                finish_ok({
                    offset: msg.offset,
                    status: msg.status,
                    exit_code: msg.exit_code,
                    signal: msg.signal,
                    truncated: msg.truncated
                })
                return
            }

            if (msg.type === "task:logs_error" && msg.stream_id === stream_id) {
                fail(classify_task_ws_error(msg.error))
            }
        },
        on_close: (event) => {
            if (!settled) {
                fail(new Error(event.reason || "Task log connection closed"))
            }
        },
        on_dead: (reason) => {
            if (!settled) {
                fail(new Error(reason || "Task log connection lost"))
            }
        }
    })

    options.signal?.addEventListener("abort", on_abort, { once: true })

    try {
        await ws.connect()
        if (!settled) {
            const open_msg: TaskLogsOpenMessage = {
                type: "task:logs_open",
                stream_id,
                task_id,
                offset: options.offset,
                tail: options.tail,
                follow: Boolean(options.follow)
            }
            ws.send_json(open_msg)
        }
        return await done_promise
    } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        fail(error)
        throw error
    } finally {
        options.signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Task logs finished")
    }
}

export async function wait_task(
    hub_url: string,
    token: string,
    task_id: string,
    options?: { signal?: AbortSignal }
): Promise<TaskWaitExitEvent> {
    let retry_delay = INITIAL_RETRY_DELAY_MS

    while (true) {
        if (options?.signal?.aborted) {
            throw make_abort_error(options.signal)
        }

        try {
            return await run_task_wait_attempt(hub_url, token, task_id, options?.signal, () => {
                retry_delay = INITIAL_RETRY_DELAY_MS
            })
        } catch (err) {
            if (options?.signal?.aborted) {
                throw err
            }
            if (err instanceof TaskRequestError && err.status >= 400 && err.status < 500) {
                throw err
            }
        }

        await sleep_abortable(retry_delay, options?.signal)
        retry_delay = Math.min(MAX_RETRY_DELAY_MS, Math.floor(retry_delay * 1.5))
    }
}

async function run_task_wait_attempt(
    hub_url: string,
    token: string,
    task_id: string,
    signal: AbortSignal | undefined,
    on_started: () => void
): Promise<TaskWaitExitEvent> {
    const req_id = crypto.randomUUID()
    let settled = false
    let resolve_done!: (event: TaskWaitExitEvent) => void
    let reject_done!: (err: Error) => void
    const done_promise = new Promise<TaskWaitExitEvent>((resolve, reject) => {
        resolve_done = resolve
        reject_done = reject
    })
    done_promise.catch(() => {})

    const finish_ok = (event: TaskWaitExitEvent): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Task wait done")
        resolve_done(event)
    }

    const fail = (err: Error): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Task wait failed")
        reject_done(err)
    }

    const on_abort = () => {
        if (ws.is_open) {
            ws.send_json({ type: "task:wait_close", req_id } satisfies TaskWaitCloseMessage)
        }
        fail(make_abort_error(signal))
    }

    const ws = new WsClient({
        url: build_ws_url(hub_url, HUB_ROUTES.WS_EXEC.path, token),
        reconnect: false,
        ping_interval_ms: WS_PING_INTERVAL_MS,
        idle_timeout_ms: WS_IDLE_TIMEOUT_MS,
        connect_timeout_ms: WS_CONNECT_TIMEOUT_MS,
        on_message: (raw) => {
            if (settled) return
            let msg: TaskWsMessage
            try {
                msg = JSON.parse(raw) as TaskWsMessage
            } catch {
                return
            }

            if (msg.type === "task:wait_started" && msg.req_id === req_id) {
                on_started()
                return
            }

            if (msg.type === "task:wait_res" && msg.req_id === req_id) {
                finish_ok({
                    code: typeof msg.code === "number" ? msg.code : null,
                    signal: typeof msg.signal === "string" ? msg.signal : null
                })
                return
            }

            if (msg.type === "task:wait_error" && msg.req_id === req_id) {
                fail(classify_task_ws_error(msg.error))
            }
        },
        on_close: (event) => {
            if (!settled) {
                fail(new Error(event.reason || "Task wait connection closed"))
            }
        },
        on_dead: (reason) => {
            if (!settled) {
                fail(new Error(reason || "Task wait connection lost"))
            }
        }
    })

    signal?.addEventListener("abort", on_abort, { once: true })

    try {
        await ws.connect()
        if (!settled) {
            ws.send_json({ type: "task:wait_open", req_id, task_id } satisfies TaskWaitOpenMessage)
        }
        return await done_promise
    } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        fail(error)
        throw error
    } finally {
        signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Task wait finished")
    }
}

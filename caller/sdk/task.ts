import {
    HUB_ROUTES,
    type ExecDetachedResponse,
    type ExecRequestPayload,
    type StreamType,
    type TaskInfo,
    type TaskKillRequestPayload,
    type TaskListResponse,
    type TaskLogsDoneEvent,
    type TaskStatusResponse,
    type TaskWaitExitEvent
} from "@core/protocol"
import type { ExecDetachedOptions, TaskLogsOptions } from "./types"

const INITIAL_RETRY_DELAY_MS = 300
const MAX_RETRY_DELAY_MS = 2000

export class TaskRequestError extends Error {
    public readonly status: number

    public constructor(message: string, status: number) {
        super(message)
        this.name = "TaskRequestError"
        this.status = status
    }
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

async function sleep_abortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error("Aborted")
    }
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", on_abort)
            resolve()
        }, ms)
        const on_abort = () => {
            clearTimeout(timer)
            reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted"))
        }
        signal?.addEventListener("abort", on_abort, { once: true })
    })
}

async function consume_sse(
    body: ReadableStream<Uint8Array>,
    on_event: (event_name: string, data: string) => boolean
): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let current_event = "message"

    const process_line = (raw_line: string): boolean => {
        const line = raw_line.endsWith("\r") ? raw_line.slice(0, -1) : raw_line
        if (line === "" || line.startsWith(":")) {
            return false
        }
        if (line.startsWith("event: ")) {
            current_event = line.slice(7).trim()
            return false
        }
        if (line.startsWith("data: ")) {
            const event_name = current_event
            current_event = "message"
            return on_event(event_name, line.slice(6))
        }
        return false
    }

    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) {
                buffer += decoder.decode()
                if (buffer.length > 0) {
                    for (const line of buffer.split("\n")) {
                        if (process_line(line)) return
                    }
                }
                return
            }

            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split("\n")
            buffer = lines.pop() || ""

            for (const line of lines) {
                if (process_line(line)) {
                    await reader.cancel().catch(() => {})
                    return
                }
            }
        }
    } finally {
        reader.releaseLock()
    }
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
        const url = new URL(hub_url)
        url.pathname = HUB_ROUTES.TASK_LOGS.path
        url.searchParams.set("task_id", task_id)
        if (cursor !== undefined) {
            url.searchParams.set("offset", String(cursor))
        } else if (options?.tail !== undefined) {
            url.searchParams.set("tail", String(options.tail))
        }
        if (follow) {
            url.searchParams.set("follow", "1")
        }

        let done_event: TaskLogsDoneEvent | null = null
        try {
            const res = await fetch(url.toString(), {
                method: HUB_ROUTES.TASK_LOGS.method,
                headers: { Authorization: `Bearer ${token}` },
                signal: options?.signal
            })

            if (!res.ok) {
                throw new TaskRequestError(await read_error_message(res), res.status)
            }

            if (!res.body) {
                throw new Error("No response body received from server")
            }

            retry_delay = INITIAL_RETRY_DELAY_MS

            await consume_sse(res.body, (event_name, data_raw) => {
                const parsed = JSON.parse(data_raw) as Record<string, unknown>
                if (event_name === "start") {
                    if (typeof parsed.offset === "number") {
                        cursor = parsed.offset
                    }
                    return false
                }
                if (event_name === "chunk") {
                    const stream = parsed.stream as StreamType
                    const data = String(parsed.data ?? "")
                    const offset = typeof parsed.offset === "number" ? parsed.offset : (cursor ?? 0)
                    cursor = offset
                    on_chunk?.(stream, data, offset)
                    return false
                }
                if (event_name === "done") {
                    done_event = parsed as unknown as TaskLogsDoneEvent
                    cursor = done_event.offset
                    return true
                }
                if (event_name === "error") {
                    throw new Error(String(parsed.message || "Task log stream error"))
                }
                return false
            })

            if (done_event) {
                return done_event
            }

            if (!follow) {
                throw new Error("Task log stream ended unexpectedly")
            }
        } catch (err) {
            if (options?.signal?.aborted) {
                throw err
            }
            if (!follow) {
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

export async function wait_task(
    hub_url: string,
    token: string,
    task_id: string,
    options?: { signal?: AbortSignal }
): Promise<TaskWaitExitEvent> {
    let retry_delay = INITIAL_RETRY_DELAY_MS

    while (true) {
        const url = new URL(hub_url)
        url.pathname = HUB_ROUTES.TASK_WAIT.path
        url.searchParams.set("task_id", task_id)

        let exit_event: TaskWaitExitEvent | null = null
        try {
            const res = await fetch(url.toString(), {
                method: HUB_ROUTES.TASK_WAIT.method,
                headers: { Authorization: `Bearer ${token}` },
                signal: options?.signal
            })

            if (!res.ok) {
                const msg = await read_error_message(res)
                throw new TaskRequestError(msg, res.status)
            }

            if (!res.body) {
                throw new Error("No response body received from server")
            }

            retry_delay = INITIAL_RETRY_DELAY_MS

            await consume_sse(res.body, (event_name, data_raw) => {
                const parsed = JSON.parse(data_raw) as Record<string, unknown>
                if (event_name === "exit") {
                    exit_event = {
                        code: typeof parsed.code === "number" ? parsed.code : null,
                        signal: typeof parsed.signal === "string" ? parsed.signal : null
                    }
                    return true
                }
                if (event_name === "error") {
                    throw new Error(String(parsed.message || "Task wait stream error"))
                }
                return false
            })

            if (exit_event) {
                return exit_event
            }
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

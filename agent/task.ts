import { spawn, type ChildProcess, type StdioOptions } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type {
    AgentToHubMessage,
    StreamType,
    TaskExecMessage,
    TaskInfo,
    TaskKillMessage,
    TaskLogsOpenMessage,
    TaskStatus,
    TaskWaitOpenMessage
} from "@core/protocol"
import { signal_process_tree_until_dead } from "./process_tree"
import { DEFAULT_MAX_TASK_LOG_BYTES, TaskLogFile } from "./task_log"

const DEFAULT_EXITED_TASK_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_MAX_EXITED_TASKS = 50

interface LogSubscriber {
    stream_id: string
    task_id: string
    send: (msg: AgentToHubMessage) => void
    cursor: number
    live: boolean
    closed: boolean
}

interface WaitSubscriber {
    req_id: string
    task_id: string
    send: (msg: AgentToHubMessage) => void
}

interface DetachedTask {
    task_id: string
    cmd: string
    cwd?: string
    status: TaskStatus
    started_at: number
    ended_at?: number
    exit_code: number | null
    signal: string | null
    child: ChildProcess
    log: TaskLogFile
    timeout_timer?: NodeJS.Timeout
    cleanup_timer?: NodeJS.Timeout
    log_subscribers: Set<LogSubscriber>
    waiters: Set<WaitSubscriber>
    evicted: boolean
}

function env_positive_int(name: string, fallback: number): number {
    const raw = process.env[name]
    if (raw === undefined || raw.trim() === "") return fallback
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) return fallback
    return Math.floor(value)
}

function task_display_cmd(msg: TaskExecMessage): string {
    return msg.argv ? msg.argv.join(" ") : msg.cmd
}

function spawn_task_process(
    msg: TaskExecMessage,
    cwd: string,
    env: NodeJS.ProcessEnv,
    stdio?: StdioOptions
): ChildProcess {
    const common = {
        cwd,
        env,
        ...(stdio ? { stdio } : {}),
        // New process group so caller disconnect or task kill can signal the command tree together.
        detached: process.platform !== "win32"
    }

    if (msg.argv) {
        const [file, ...args] = msg.argv
        return spawn(file!, args, { ...common, shell: false })
    }

    return spawn(msg.cmd, { ...common, shell: true })
}

export class TaskManager {
    private readonly log_dir: string
    private readonly max_log_bytes: number
    private readonly exited_ttl_ms: number
    private readonly max_exited_tasks: number
    private foreground_tasks: Map<string, ChildProcess> = new Map()
    private detached_tasks: Map<string, DetachedTask> = new Map()
    private log_streams: Map<string, LogSubscriber> = new Map()
    private waiters: Map<string, WaitSubscriber> = new Map()

    public constructor(instance_id: string) {
        this.log_dir = path.join(os.tmpdir(), "rexec-tasks", instance_id)
        this.max_log_bytes = env_positive_int("REXEC_TASK_MAX_LOG_BYTES", DEFAULT_MAX_TASK_LOG_BYTES)
        this.exited_ttl_ms = env_positive_int("REXEC_TASK_EXITED_TTL_MS", DEFAULT_EXITED_TASK_TTL_MS)
        this.max_exited_tasks = env_positive_int("REXEC_TASK_MAX_EXITED", DEFAULT_MAX_EXITED_TASKS)
    }

    public execute(msg: TaskExecMessage, base_workspace: string, send: (msg: AgentToHubMessage) => void): void {
        if (msg.detach) {
            this.execute_detached(msg, base_workspace, send)
            return
        }
        this.execute_foreground(msg, base_workspace, send)
    }

    private execute_foreground(
        msg: TaskExecMessage,
        base_workspace: string,
        send: (msg: AgentToHubMessage) => void
    ): void {
        const { task_id, cwd, env } = msg
        const display_cmd = task_display_cmd(msg)
        const task_cwd = cwd ? path.resolve(base_workspace, cwd) : base_workspace
        const task_env = { ...process.env, ...env }

        console.log(`[rexec-agent] [task:${task_id.slice(0, 8)}] Spawning: ${display_cmd} (cwd: ${task_cwd})`)

        let child: ChildProcess
        try {
            child = spawn_task_process(msg, task_cwd, task_env)
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            console.error(`[rexec-agent] [task:${task_id.slice(0, 8)}] Spawn error:`, err)
            send({
                type: "task:chunk",
                task_id,
                stream: "stderr",
                data: `rexec: failed to spawn process: ${message}\n`
            })
            send({
                type: "task:exit",
                task_id,
                code: 1,
                signal: null
            })
            return
        }

        this.foreground_tasks.set(task_id, child)

        let finished = false
        const finish_foreground = (code: number | null, signal: NodeJS.Signals | null) => {
            if (finished) return
            finished = true
            this.foreground_tasks.delete(task_id)
            send({
                type: "task:exit",
                task_id,
                code,
                signal
            })
        }

        child.stdout?.setEncoding("utf-8")
        child.stderr?.setEncoding("utf-8")

        child.stdout?.on("data", (chunk: string) => {
            send({
                type: "task:chunk",
                task_id,
                stream: "stdout",
                data: chunk
            })
        })

        child.stderr?.on("data", (chunk: string) => {
            send({
                type: "task:chunk",
                task_id,
                stream: "stderr",
                data: chunk
            })
        })

        child.on("close", (code, signal) => {
            if (finished) return
            console.log(
                `[rexec-agent] [task:${task_id.slice(0, 8)}] Exited with code ${code}${signal ? ` (signal: ${signal})` : ""}`
            )
            finish_foreground(code, signal)
        })

        child.on("error", (err) => {
            console.error(`[rexec-agent] [task:${task_id.slice(0, 8)}] Spawn error:`, err)
            if (finished) return
            send({
                type: "task:chunk",
                task_id,
                stream: "stderr",
                data: `rexec: failed to spawn process: ${err.message}\n`
            })
            const exit_code = (err as NodeJS.ErrnoException).code === "ENOENT" ? 127 : 1
            finish_foreground(exit_code, null)
        })
    }

    private execute_detached(
        msg: TaskExecMessage,
        base_workspace: string,
        send: (msg: AgentToHubMessage) => void
    ): void {
        const { task_id, cwd, env, timeout_ms } = msg
        const display_cmd = task_display_cmd(msg)
        const task_cwd = cwd ? path.resolve(base_workspace, cwd) : base_workspace
        const task_env = { ...process.env, ...env }

        let log: TaskLogFile
        try {
            log = new TaskLogFile(this.log_dir, task_id, this.max_log_bytes)
        } catch (err) {
            send({
                type: "task:start_error",
                task_id,
                error: `Failed to initialize task log: ${(err as Error).message}`
            })
            return
        }

        console.log(`[rexec-agent] [task:${task_id.slice(0, 8)}] Spawning detached: ${display_cmd} (cwd: ${task_cwd})`)

        let child: ChildProcess
        try {
            child = spawn_task_process(msg, task_cwd, task_env, ["ignore", "pipe", "pipe"])
        } catch (err) {
            log.remove()
            const message = err instanceof Error ? err.message : String(err)
            console.error(`[rexec-agent] [task:${task_id.slice(0, 8)}] Detached spawn error:`, err)
            send({
                type: "task:start_error",
                task_id,
                error: `Failed to spawn process: ${message}`
            })
            return
        }

        const task: DetachedTask = {
            task_id,
            cmd: display_cmd,
            cwd,
            status: "running",
            started_at: Date.now(),
            exit_code: null,
            signal: null,
            child,
            log,
            log_subscribers: new Set(),
            waiters: new Set(),
            evicted: false
        }

        let spawned = false

        child.stdout?.setEncoding("utf-8")
        child.stderr?.setEncoding("utf-8")

        child.stdout?.on("data", (chunk: string) => {
            this.on_detached_chunk(task, "stdout", chunk)
        })

        child.stderr?.on("data", (chunk: string) => {
            this.on_detached_chunk(task, "stderr", chunk)
        })

        child.once("spawn", () => {
            spawned = true
            this.detached_tasks.set(task_id, task)

            if (timeout_ms && timeout_ms > 0) {
                task.timeout_timer = setTimeout(() => {
                    if (task.status !== "running") return
                    console.log(`[rexec-agent] [task:${task_id.slice(0, 8)}] Timed out after ${timeout_ms}ms`)
                    this.signal_child(task.child, "SIGTERM")
                }, timeout_ms)
                task.timeout_timer.unref()
            }

            send({
                type: "task:started",
                task_id,
                task: this.to_task_info(task)
            })
        })

        child.once("error", (err) => {
            console.error(`[rexec-agent] [task:${task_id.slice(0, 8)}] Detached spawn error:`, err)
            if (!spawned) {
                log.remove()
                send({
                    type: "task:start_error",
                    task_id,
                    error: `Failed to spawn process: ${err.message}`
                })
                return
            }
            this.on_detached_chunk(task, "stderr", `rexec: process error: ${err.message}\n`)
            this.finish_detached(task, 1, null)
        })

        child.once("close", (code, signal) => {
            if (!spawned) return
            this.finish_detached(task, code, signal)
        })
    }

    private on_detached_chunk(task: DetachedTask, stream: StreamType, data: string): void {
        if (data.length === 0) return
        const appended = task.log.append(stream, data)
        const offset = appended.end_offset

        for (const sub of task.log_subscribers) {
            if (!sub.live || sub.closed) continue
            sub.cursor = offset
            sub.send({
                type: "task:logs_chunk",
                stream_id: sub.stream_id,
                stream,
                data,
                offset
            })
        }
    }

    private finish_detached(task: DetachedTask, code: number | null, signal: NodeJS.Signals | null): void {
        if (task.status === "exited") return

        if (task.timeout_timer) {
            clearTimeout(task.timeout_timer)
            task.timeout_timer = undefined
        }

        task.status = "exited"
        task.exit_code = code
        task.signal = signal ?? null
        task.ended_at = Date.now()
        task.log.close_writer()

        console.log(
            `[rexec-agent] [task:${task.task_id.slice(0, 8)}] Detached exited with code ${code}${signal ? ` (signal: ${signal})` : ""}`
        )

        for (const sub of task.log_subscribers) {
            if (!sub.live || sub.closed) continue
            sub.send({
                type: "task:logs_end",
                stream_id: sub.stream_id,
                offset: sub.cursor,
                status: task.status,
                exit_code: task.exit_code,
                signal: task.signal,
                truncated: task.log.truncated || undefined
            })
            this.remove_log_subscriber(sub)
        }

        for (const waiter of task.waiters) {
            waiter.send({
                type: "task:wait_res",
                req_id: waiter.req_id,
                task_id: task.task_id,
                code: task.exit_code,
                signal: task.signal
            })
            this.remove_waiter(waiter)
        }

        task.cleanup_timer = setTimeout(() => {
            this.evict_detached(task)
        }, this.exited_ttl_ms)
        task.cleanup_timer.unref()

        this.prune_exited_tasks()
    }

    private prune_exited_tasks(): void {
        const exited: DetachedTask[] = []
        for (const task of this.detached_tasks.values()) {
            if (task.status === "exited") exited.push(task)
        }
        if (exited.length <= this.max_exited_tasks) return

        exited.sort((a, b) => (a.ended_at ?? a.started_at) - (b.ended_at ?? b.started_at))
        const excess = exited.length - this.max_exited_tasks
        for (let i = 0; i < excess; i++) {
            this.evict_detached(exited[i])
        }
    }

    private evict_detached(task: DetachedTask): void {
        if (task.cleanup_timer) {
            clearTimeout(task.cleanup_timer)
            task.cleanup_timer = undefined
        }
        this.detached_tasks.delete(task.task_id)
        task.evicted = true
        if (task.log_subscribers.size === 0) {
            task.log.remove()
        }
    }

    public list_detached(): TaskInfo[] {
        const tasks: TaskInfo[] = []
        for (const task of this.detached_tasks.values()) {
            tasks.push(this.to_task_info(task))
        }
        tasks.sort((a, b) => b.started_at - a.started_at)
        return tasks
    }

    public get_detached(task_id: string): TaskInfo | undefined {
        const task = this.detached_tasks.get(task_id)
        return task ? this.to_task_info(task) : undefined
    }

    public kill(msg: TaskKillMessage, send?: (msg: AgentToHubMessage) => void): void {
        const signal = (msg.signal as NodeJS.Signals) || "SIGTERM"
        const fg_child = this.foreground_tasks.get(msg.task_id)
        if (fg_child) {
            console.log(`[rexec-agent] Killing task ${msg.task_id.slice(0, 8)} with signal ${signal}`)
            this.signal_child(fg_child, signal)
            if (msg.req_id && send) {
                send({ type: "task:kill_res", req_id: msg.req_id, task_id: msg.task_id, killed: true })
            }
            return
        }

        const detached = this.detached_tasks.get(msg.task_id)
        if (!detached) {
            if (msg.req_id && send) {
                send({
                    type: "task:kill_res",
                    req_id: msg.req_id,
                    task_id: msg.task_id,
                    killed: false,
                    error: "Task not found"
                })
            }
            return
        }

        if (detached.status === "exited") {
            if (msg.req_id && send) {
                send({
                    type: "task:kill_res",
                    req_id: msg.req_id,
                    task_id: msg.task_id,
                    killed: false,
                    error: "Task has already exited"
                })
            }
            return
        }

        console.log(`[rexec-agent] Killing detached task ${msg.task_id.slice(0, 8)} with signal ${signal}`)
        this.signal_child(detached.child, signal)
        if (msg.req_id && send) {
            send({ type: "task:kill_res", req_id: msg.req_id, task_id: msg.task_id, killed: true })
        }
    }

    public open_logs(msg: TaskLogsOpenMessage, send: (msg: AgentToHubMessage) => void): void {
        const task = this.detached_tasks.get(msg.task_id)
        if (!task) {
            send({
                type: "task:logs_error",
                stream_id: msg.stream_id,
                error: "Task not found"
            })
            return
        }

        const subscriber: LogSubscriber = {
            stream_id: msg.stream_id,
            task_id: msg.task_id,
            send,
            cursor: 0,
            live: false,
            closed: false
        }
        this.log_streams.set(msg.stream_id, subscriber)
        task.log_subscribers.add(subscriber)

        void this.pump_logs(task, subscriber, msg)
    }

    private async pump_logs(task: DetachedTask, sub: LogSubscriber, msg: TaskLogsOpenMessage): Promise<void> {
        let started_sent = false
        try {
            const use_tail = msg.tail !== undefined && msg.offset === undefined
            if (use_tail) {
                const snapshot_end = task.log.bytes_written
                const tail_records = await task.log.read_tail(msg.tail ?? 0, snapshot_end)
                if (sub.closed) {
                    this.remove_log_subscriber(sub, task)
                    return
                }
                sub.send({
                    type: "task:logs_started",
                    stream_id: sub.stream_id,
                    offset: snapshot_end,
                    truncated: task.log.truncated || undefined
                })
                started_sent = true
                for (const rec of tail_records) {
                    if (sub.closed) {
                        this.remove_log_subscriber(sub, task)
                        return
                    }
                    sub.cursor = rec.offset
                    sub.send({
                        type: "task:logs_chunk",
                        stream_id: sub.stream_id,
                        stream: rec.stream,
                        data: rec.data,
                        offset: rec.offset
                    })
                }
                sub.cursor = snapshot_end
            } else {
                const start_offset = Math.max(0, Math.min(msg.offset ?? 0, task.log.bytes_written))
                sub.cursor = start_offset
                sub.send({
                    type: "task:logs_started",
                    stream_id: sub.stream_id,
                    offset: start_offset,
                    truncated: task.log.truncated || undefined
                })
                started_sent = true
            }

            while (!sub.closed && sub.cursor < task.log.bytes_written) {
                const target_end = task.log.bytes_written
                const next_cursor = await task.log.stream_from(sub.cursor, target_end, (rec) => {
                    if (sub.closed) return false
                    sub.cursor = rec.offset
                    sub.send({
                        type: "task:logs_chunk",
                        stream_id: sub.stream_id,
                        stream: rec.stream,
                        data: rec.data,
                        offset: rec.offset
                    })
                    return true
                })
                if (next_cursor <= sub.cursor && sub.cursor < target_end) break
                sub.cursor = next_cursor
            }

            if (sub.closed) {
                this.remove_log_subscriber(sub, task)
                return
            }

            if (!msg.follow || task.status === "exited") {
                sub.send({
                    type: "task:logs_end",
                    stream_id: sub.stream_id,
                    offset: sub.cursor,
                    status: task.status,
                    exit_code: task.exit_code,
                    signal: task.signal,
                    truncated: task.log.truncated || undefined
                })
                this.remove_log_subscriber(sub, task)
                return
            }

            // Synchronous transition after catching up to bytes_written prevents dropped/duplicate chunks.
            sub.live = true
        } catch (err) {
            if (!sub.closed) {
                const message = err instanceof Error ? err.message : String(err)
                sub.send({
                    type: "task:logs_error",
                    stream_id: sub.stream_id,
                    error: started_sent ? `Failed reading task logs: ${message}` : message
                })
            }
            this.remove_log_subscriber(sub, task)
        }
    }

    public close_logs(stream_id: string): void {
        const sub = this.log_streams.get(stream_id)
        if (!sub) return
        sub.closed = true
        this.remove_log_subscriber(sub)
    }

    public open_wait(msg: TaskWaitOpenMessage, send: (msg: AgentToHubMessage) => void): void {
        const task = this.detached_tasks.get(msg.task_id)
        if (!task) {
            send({
                type: "task:wait_error",
                req_id: msg.req_id,
                error: "Task not found"
            })
            return
        }

        send({ type: "task:wait_started", req_id: msg.req_id })

        if (task.status === "exited") {
            send({
                type: "task:wait_res",
                req_id: msg.req_id,
                task_id: task.task_id,
                code: task.exit_code,
                signal: task.signal
            })
            return
        }

        const waiter: WaitSubscriber = {
            req_id: msg.req_id,
            task_id: task.task_id,
            send
        }
        this.waiters.set(msg.req_id, waiter)
        task.waiters.add(waiter)
    }

    public close_wait(req_id: string): void {
        const waiter = this.waiters.get(req_id)
        if (!waiter) return
        this.remove_waiter(waiter)
    }

    /** Detach transient log/wait subscribers on exec channel reconnect without disturbing running detached tasks. */
    public detach_streams(): void {
        for (const sub of this.log_streams.values()) {
            sub.closed = true
            this.remove_log_subscriber(sub)
        }
        for (const waiter of this.waiters.values()) {
            this.remove_waiter(waiter)
        }
    }

    public abort_all(): void {
        this.detach_streams()

        for (const [task_id, child] of this.foreground_tasks) {
            console.log(`[rexec-agent] Terminating running task ${task_id.slice(0, 8)}`)
            this.signal_child(child, "SIGTERM")
        }
        this.foreground_tasks.clear()

        for (const [task_id, task] of this.detached_tasks) {
            if (task.timeout_timer) clearTimeout(task.timeout_timer)
            if (task.cleanup_timer) clearTimeout(task.cleanup_timer)
            if (task.status === "running") {
                console.log(`[rexec-agent] Terminating detached task ${task_id.slice(0, 8)}`)
                this.signal_child(task.child, "SIGTERM")
            }
            task.log.remove()
        }
        this.detached_tasks.clear()

        try {
            fs.rmSync(this.log_dir, { recursive: true, force: true })
        } catch {
            // Ignore cleanup errors.
        }
    }

    private remove_log_subscriber(sub: LogSubscriber, task_ref?: DetachedTask): void {
        sub.closed = true
        sub.live = false
        this.log_streams.delete(sub.stream_id)
        const task = task_ref ?? this.detached_tasks.get(sub.task_id)
        if (task) {
            task.log_subscribers.delete(sub)
            if (task.evicted && task.log_subscribers.size === 0) {
                task.log.remove()
            }
        }
    }

    private remove_waiter(waiter: WaitSubscriber): void {
        this.waiters.delete(waiter.req_id)
        const task = this.detached_tasks.get(waiter.task_id)
        task?.waiters.delete(waiter)
    }

    private to_task_info(task: DetachedTask): TaskInfo {
        return {
            task_id: task.task_id,
            cmd: task.cmd,
            cwd: task.cwd,
            status: task.status,
            started_at: task.started_at,
            ended_at: task.ended_at,
            exit_code: task.exit_code,
            signal: task.signal,
            log_bytes: task.log.bytes_written,
            log_truncated: task.log.truncated || undefined
        }
    }

    private signal_child(child: ChildProcess, signal: NodeJS.Signals): void {
        const pid = child.pid
        if (pid === undefined) return
        signal_process_tree_until_dead(pid, signal, () => child.exitCode !== null || child.signalCode !== null)
    }
}

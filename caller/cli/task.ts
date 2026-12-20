import os from "node:os"
import type { RexecCaller, TaskInfo } from "../sdk"
import { format_bytes } from "./ui"

function format_duration_ms(ms: number): string {
    const total_s = Math.max(0, Math.floor(ms / 1000))
    const hours = Math.floor(total_s / 3600)
    const minutes = Math.floor((total_s % 3600) / 60)
    const seconds = total_s % 60
    if (hours > 0) return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`
    if (minutes > 0) return seconds > 0 ? `${minutes}m${seconds}s` : `${minutes}m`
    return `${seconds}s`
}

function format_exit(task: TaskInfo): string {
    if (task.status === "running") return "-"
    if (task.signal) return task.signal
    if (task.exit_code !== null) return String(task.exit_code)
    return "-"
}

function format_log_size(task: TaskInfo): string {
    const base = format_bytes(task.log_bytes)
    return task.log_truncated ? `${base}+` : base
}

function format_single_line_cmd(cmd: string): string {
    return cmd.replace(/\s+/g, " ").trim()
}

export async function resolve_task(caller: RexecCaller, prefix: string): Promise<TaskInfo> {
    const tasks = await caller.list_tasks()
    const exact = tasks.find((task) => task.task_id === prefix)
    if (exact) return exact
    const matches = tasks.filter((task) => task.task_id.startsWith(prefix))
    if (matches.length === 1) return matches[0]
    if (matches.length === 0) {
        throw new Error(`No task matches '${prefix}'`)
    }
    const lines = matches
        .map((task) => `${task.task_id}  ${task.status}  ${format_single_line_cmd(task.cmd)}`)
        .join("\n")
    throw new Error(`Task '${prefix}' matches multiple tasks:\n${lines}`)
}

export async function list_cli_tasks(caller: RexecCaller): Promise<void> {
    const tasks = await caller.list_tasks()
    if (tasks.length === 0) {
        console.log("No background tasks.")
        return
    }

    const now = Date.now()
    const headers = ["ID", "STATUS", "EXIT", "DURATION", "LOGS", "CMD", "CWD"]
    const rows = tasks.map((task) => [
        task.task_id.slice(0, 8),
        task.status,
        format_exit(task),
        format_duration_ms((task.ended_at ?? now) - task.started_at),
        format_log_size(task),
        format_single_line_cmd(task.cmd),
        task.cwd || ""
    ])

    const widths = headers.map((header, index) =>
        Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0))
    )
    const format_row = (cells: string[]) =>
        cells.map((cell, index) => (index === cells.length - 1 ? cell : cell.padEnd(widths[index] ?? 0))).join("  ")

    console.log(format_row(headers))
    for (const row of rows) console.log(format_row(row))
}

export async function show_task_status(caller: RexecCaller, prefix: string): Promise<void> {
    const resolved = await resolve_task(caller, prefix)
    const task = await caller.get_task(resolved.task_id)
    const duration_ms = (task.ended_at ?? Date.now()) - task.started_at

    console.log(`ID:       ${task.task_id}`)
    console.log(`Status:   ${task.status}`)
    if (task.status === "exited") {
        console.log(`Exit:     ${task.exit_code !== null ? task.exit_code : "-"}`)
        if (task.signal) {
            console.log(`Signal:   ${task.signal}`)
        }
    }
    console.log(`Started:  ${new Date(task.started_at).toISOString()}`)
    if (task.ended_at !== undefined) {
        console.log(`Ended:    ${new Date(task.ended_at).toISOString()}`)
    }
    console.log(`Duration: ${format_duration_ms(duration_ms)}`)
    console.log(`Logs:     ${format_log_size(task)}${task.log_truncated ? " (truncated)" : ""}`)
    if (task.cwd) {
        console.log(`CWD:      ${task.cwd}`)
    }
    console.log(`Command:  ${task.cmd}`)
}

export async function run_task_logs(
    caller: RexecCaller,
    prefix: string,
    options: { follow: boolean; tail?: number }
): Promise<number> {
    const task = await resolve_task(caller, prefix)
    const abort_controller = new AbortController()
    let signal_exit_code: number | null = null

    const on_signal = (exit_code: number) => {
        if (signal_exit_code !== null) return
        signal_exit_code = exit_code
        abort_controller.abort()
    }
    const on_sigint = () => on_signal(130)
    const on_sigterm = () => on_signal(143)
    const on_sighup = () => on_signal(129)

    process.on("SIGINT", on_sigint)
    process.on("SIGTERM", on_sigterm)
    process.on("SIGHUP", on_sighup)

    try {
        await caller.stream_task_logs(
            task.task_id,
            {
                follow: options.follow,
                tail: options.tail,
                signal: abort_controller.signal
            },
            (stream, data) => {
                if (signal_exit_code !== null) return
                if (stream === "stdout") process.stdout.write(data)
                else process.stderr.write(data)
            }
        )
        return signal_exit_code ?? 0
    } catch (err) {
        if (signal_exit_code !== null) {
            return signal_exit_code
        }
        throw err
    } finally {
        process.off("SIGINT", on_sigint)
        process.off("SIGTERM", on_sigterm)
        process.off("SIGHUP", on_sighup)
    }
}

function exit_code_from_wait(code: number | null, signal?: string | null): number {
    if (code !== null) return code
    if (signal) {
        const signals = os.constants.signals as Record<string, number>
        const num = signals[signal]
        if (typeof num === "number" && num > 0) return 128 + num
    }
    return 1
}

export async function run_task_wait(caller: RexecCaller, prefix: string): Promise<number> {
    const task = await resolve_task(caller, prefix)
    const abort_controller = new AbortController()
    let signal_exit_code: number | null = null

    const on_signal = (exit_code: number) => {
        if (signal_exit_code !== null) return
        signal_exit_code = exit_code
        abort_controller.abort()
    }
    const on_sigint = () => on_signal(130)
    const on_sigterm = () => on_signal(143)
    const on_sighup = () => on_signal(129)

    process.on("SIGINT", on_sigint)
    process.on("SIGTERM", on_sigterm)
    process.on("SIGHUP", on_sighup)

    try {
        const result = await caller.wait_task(task.task_id, { signal: abort_controller.signal })
        return exit_code_from_wait(result.code, result.signal)
    } catch (err) {
        if (signal_exit_code !== null) {
            return signal_exit_code
        }
        throw err
    } finally {
        process.off("SIGINT", on_sigint)
        process.off("SIGTERM", on_sigterm)
        process.off("SIGHUP", on_sighup)
    }
}

export async function kill_cli_task(caller: RexecCaller, prefix: string): Promise<void> {
    const task = await resolve_task(caller, prefix)
    await caller.kill_task(task.task_id)
    console.log(`Killed task ${task.task_id.slice(0, 8)} (${format_single_line_cmd(task.cmd)})`)
}

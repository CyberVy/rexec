import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { RexecCaller, type ExecTarget } from "../sdk"
import { create_node_sink, create_node_source } from "@adapters/nodejs"
import { parse_cli_args, print_usage, type ParsedCli } from "./args"
import { run_port_forward } from "./forward"
import { handle_node_command, resolve_node_target, type ResolvedNodeTarget } from "./node"
import { kill_cli_task, list_cli_tasks, run_task_logs, run_task_wait, show_task_status } from "./task"
import { list_tty_sessions, resolve_tty_session, run_tty } from "./tty"
import { format_bytes, render_progress } from "./ui"

function format_error(err: unknown): string {
    if (!(err instanceof Error)) return String(err)
    const parts: string[] = [err.message || err.name]
    const seen = new Set<unknown>([err])
    let cause: unknown = err.cause
    while (cause !== undefined && cause !== null && !seen.has(cause)) {
        seen.add(cause)
        if (cause instanceof Error) {
            const code = "code" in cause && typeof cause.code === "string" ? cause.code : undefined
            const detail = cause.message || cause.name
            parts.push(code && !detail.includes(code) ? `${detail} [${code}]` : detail)
            cause = cause.cause
        } else {
            parts.push(String(cause))
            break
        }
    }
    if (parts.length === 1) return parts[0]!
    return `${parts[0]} (cause: ${parts.slice(1).join(" -> ")})`
}

async function handle_status(caller: RexecCaller, target: ResolvedNodeTarget): Promise<void> {
    try {
        const data = await caller.get_status()
        if (target.node_name) {
            const source_note = target.source === "project" ? " (.rexec)" : ""
            console.log(`Node: ${target.node_name}${source_note}`)
        }
        console.log(`Hub Status: ${data.status}`)
        if (data.node_id) {
            console.log(`Node ID: ${data.node_id}`)
        }
        console.log(`Agent Connected: ${data.agent_connected ? "YES (Online)" : "NO (Offline)"}`)
        if (data.channels) {
            const c = data.channels
            console.log(
                `Channels: pty=${c.pty ? "on" : "off"} forward=${c.forward ? "on" : "off"} exec=${c.exec ? "on" : "off"} file=${c.file ? "on" : "off"}`
            )
        }
        console.log(`Active Tasks: ${data.active_tasks}`)
        process.exit(data.agent_connected ? 0 : 1)
    } catch (err) {
        console.error(`Failed to connect to Hub: ${format_error(err)}`)
        process.exit(1)
    }
}

async function handle_pull(
    caller: RexecCaller,
    remote_path: string,
    local_path: string | undefined,
    force: boolean,
    recursive: boolean
): Promise<void> {
    if (!remote_path) {
        console.error("Error: Missing remote file path. Usage: rexec pull <remote_path> [local_path]")
        process.exit(1)
    }

    let target_local = local_path || path.basename(remote_path)
    if (!recursive) {
        if (
            target_local.endsWith("/") ||
            target_local.endsWith("\\") ||
            (fs.existsSync(target_local) && fs.statSync(target_local).isDirectory())
        ) {
            target_local = path.join(target_local, path.basename(remote_path))
        }
        if (fs.existsSync(target_local) && !force) {
            console.error(`Error: Local file '${target_local}' already exists. Use -f or --force to overwrite.`)
            process.exit(1)
        }
    }

    const sink = create_node_sink(target_local, recursive)
    const hash = crypto.createHash("sha256")

    try {
        const res = await caller.pull(remote_path, sink, {
            recursive,
            on_progress(info, chunk) {
                hash.update(chunk)
                render_progress(recursive ? "Pulling directory" : "Pulling", info)
            }
        })

        if (process.stderr.isTTY) {
            process.stderr.write("\r" + " ".repeat(80) + "\r")
        }

        if (res.is_directory) {
            console.log(
                `✓ Downloaded directory '${remote_path}' -> '${target_local}' (${format_bytes(res.transferred)})`
            )
        } else {
            const sha256 = hash.digest("hex")
            console.log(
                `✓ Downloaded '${remote_path}' -> '${target_local}' (${format_bytes(res.transferred)}, sha256: ${sha256.slice(0, 12)}...)`
            )
        }
    } catch (err) {
        sink.cleanup?.()
        if (process.stderr.isTTY) {
            process.stderr.write("\r" + " ".repeat(80) + "\r")
        }
        console.error(`[rexec pull error] ${format_error(err)}`)
        process.exit(1)
    }
}

async function handle_push(
    caller: RexecCaller,
    local_path: string,
    remote_path: string | undefined,
    recursive: boolean
): Promise<void> {
    if (!local_path) {
        console.error("Error: Missing local file path. Usage: rexec push <local_path> [remote_path]")
        process.exit(1)
    }

    let source: ReturnType<typeof create_node_source>
    try {
        source = create_node_source(local_path, recursive)
    } catch (err) {
        console.error(`Error: ${(err as Error).message}`)
        process.exit(1)
    }

    let target_remote = remote_path || path.basename(local_path)
    if (target_remote.endsWith("/") || target_remote.endsWith("\\")) {
        target_remote = path.posix.join(target_remote, path.basename(local_path))
    }

    const hash = crypto.createHash("sha256")
    try {
        const res = await caller.push(source, target_remote, {
            on_progress(info, chunk) {
                hash.update(chunk)
                render_progress(source.is_directory ? "Pushing directory" : "Pushing", info)
            }
        })

        if (process.stderr.isTTY) {
            process.stderr.write("\r" + " ".repeat(80) + "\r")
        }

        if (res.is_directory) {
            console.log(`✓ Pushed directory '${local_path}' -> '${target_remote}' (${format_bytes(res.transferred)})`)
        } else {
            const local_sha256 = hash.digest("hex")
            const sha256 = res.sha256 || local_sha256
            console.log(
                `✓ Pushed '${local_path}' -> '${target_remote}' (${format_bytes(res.transferred)}, sha256: ${sha256.slice(0, 12)}...)`
            )
        }
    } catch (err) {
        source.cleanup?.()
        if (process.stderr.isTTY) {
            process.stderr.write("\r" + " ".repeat(80) + "\r")
        }
        console.error(`[rexec push error] ${format_error(err)}`)
        process.exit(1)
    }
}

async function handle_exec(caller: RexecCaller, parsed: ParsedCli): Promise<void> {
    let exec_target: ExecTarget
    if (parsed.no_shell) {
        if (parsed.args.length === 0 || !parsed.args[0]!.trim()) {
            console.error("Error: No command provided to execute. Usage: rexec exec [options] [--] <command...>")
            process.exit(1)
        }
        exec_target = { argv: parsed.args }
    } else {
        const cmd = parsed.args.join(" ").trim()
        if (!cmd) {
            console.error("Error: No command provided to execute. Usage: rexec exec [options] [--] <command...>")
            process.exit(1)
        }
        exec_target = { cmd }
    }

    if (parsed.detach) {
        try {
            const task = await caller.start_task({
                ...exec_target,
                cwd: parsed.cwd,
                timeout_ms: parsed.timeout_ms
            })
            console.log(task.task_id)
        } catch (err) {
            console.error(`[rexec exec error] ${format_error(err)}`)
            process.exit(1)
        }
        return
    }

    const timeout_ms = parsed.timeout_ms ?? 300000
    const abort_controller = new AbortController()
    let is_interrupted = false

    const ignore_stdio_error = () => {}
    const on_signal = (signal: NodeJS.Signals, exit_code: number) => {
        if (is_interrupted) return
        is_interrupted = true
        process.exitCode = exit_code
        process.stdout.on("error", ignore_stdio_error)
        process.stderr.on("error", ignore_stdio_error)
        abort_controller.abort()
        if (signal !== "SIGHUP") {
            process.stderr.write("\n[rexec] Interrupt received, terminating remote task...\n")
        }
        setTimeout(() => process.exit(exit_code), 1000).unref()
    }
    const on_sigint = () => on_signal("SIGINT", 130)
    const on_sigterm = () => on_signal("SIGTERM", 143)
    const on_sighup = () => on_signal("SIGHUP", 129)

    process.on("SIGINT", on_sigint)
    process.on("SIGTERM", on_sigterm)
    process.on("SIGHUP", on_sighup)

    try {
        const exit_code = await caller.exec(
            { ...exec_target, cwd: parsed.cwd, timeout_ms, signal: abort_controller.signal },
            (stream, data) => {
                if (is_interrupted) return
                if (stream === "stdout") process.stdout.write(data)
                else process.stderr.write(data)
            }
        )
        if (!is_interrupted) {
            process.exitCode = exit_code
        }
    } catch (err) {
        if (!is_interrupted) {
            console.error(`\n[rexec error] ${format_error(err)}`)
            process.exit(1)
        }
    } finally {
        if (!is_interrupted) {
            process.off("SIGINT", on_sigint)
            process.off("SIGTERM", on_sigterm)
            process.off("SIGHUP", on_sighup)
        }
    }
}

async function handle_task(caller: RexecCaller, parsed: ParsedCli): Promise<void> {
    try {
        if (!parsed.task_action) {
            throw new Error("Missing task action. Usage: rexec task <list|status|logs|wait|kill> ...")
        }
        if (parsed.task_action !== "logs" && (parsed.follow || parsed.tail !== undefined)) {
            throw new Error("-f/--follow and --tail only apply to 'rexec task logs'")
        }
        if (parsed.task_action === "list") {
            if (parsed.args.length > 0) throw new Error("Usage: rexec task list")
            await list_cli_tasks(caller)
            return
        }
        if (parsed.task_action === "status") {
            await show_task_status(caller, require_single_arg("rexec task status <task_id>", parsed.args))
            return
        }
        if (parsed.task_action === "logs") {
            const code = await run_task_logs(
                caller,
                require_single_arg("rexec task logs [-f] [--tail N] <task_id>", parsed.args),
                {
                    follow: parsed.follow,
                    tail: parsed.tail
                }
            )
            await exit_after_flush(code)
        }
        if (parsed.task_action === "wait") {
            const code = await run_task_wait(caller, require_single_arg("rexec task wait <task_id>", parsed.args))
            await exit_after_flush(code)
        }
        if (parsed.task_action === "kill") {
            await kill_cli_task(caller, require_single_arg("rexec task kill <task_id>", parsed.args))
            return
        }
    } catch (err) {
        console.error(`[rexec task error] ${format_error(err)}`)
        process.exit(1)
    }
}

async function handle_tty(caller: RexecCaller, parsed: ParsedCli): Promise<void> {
    try {
        const file = parsed.args[0]
        await exit_after_flush(
            await run_tty(caller, {
                file,
                args: file ? parsed.args.slice(1) : undefined,
                cwd: parsed.cwd,
                persistent: parsed.persistent
            })
        )
    } catch (err) {
        console.error(`[rexec tty error] ${format_error(err)}`)
        process.exit(1)
    }
}

async function handle_session(caller: RexecCaller, parsed: ParsedCli): Promise<void> {
    try {
        if (!parsed.session_action) {
            throw new Error("Missing session action. Usage: rexec session <list|attach|persist|kill> ...")
        }
        if (parsed.session_action === "list") {
            if (parsed.args.length > 0) throw new Error("Usage: rexec session list")
            await list_tty_sessions(caller)
            return
        }
        if (parsed.session_action === "attach") {
            const session = await resolve_tty_session(
                caller,
                require_single_arg("rexec session attach <session_id>", parsed.args)
            )
            await exit_after_flush(await run_tty(caller, { session_id: session.session_id }))
        }
        if (parsed.session_action === "kill") {
            const session = await resolve_tty_session(
                caller,
                require_single_arg("rexec session kill <session_id>", parsed.args)
            )
            await caller.kill_pty(session.session_id)
            console.log(`Killed session ${session.session_id.slice(0, 8)} (${session.command || "shell"})`)
            return
        }
        if (parsed.session_action === "persist") {
            const [session_arg, flag, ...extra] = parsed.args
            if (!session_arg || (flag !== "on" && flag !== "off") || extra.length > 0) {
                throw new Error("Usage: rexec session persist <session_id> on|off")
            }
            const session = await resolve_tty_session(caller, session_arg)
            const persistent = flag === "on"
            await caller.set_pty_persistent(session.session_id, persistent)
            console.log(`Session ${session.session_id.slice(0, 8)} persistent ${flag}`)
            return
        }
    } catch (err) {
        console.error(`[rexec session error] ${format_error(err)}`)
        process.exit(1)
    }
}

async function exit_after_flush(code: number): Promise<never> {
    await Promise.all([flush_stream(process.stdout), flush_stream(process.stderr)])
    process.exit(code)
}

function flush_stream(stream: NodeJS.WriteStream): Promise<void> {
    if (stream.destroyed || !stream.writable) return Promise.resolve()
    return new Promise((resolve) => {
        const done = () => {
            stream.off("error", done)
            stream.off("close", done)
            resolve()
        }
        stream.once("error", done)
        stream.once("close", done)
        stream.write("", done)
    })
}

function require_single_arg(usage: string, args: string[]): string {
    if (args.length !== 1 || !args[0]) {
        throw new Error(`Usage: ${usage}`)
    }
    return args[0]
}

async function handle_forward(caller: RexecCaller, port_arg: string | undefined, second_arg?: string): Promise<void> {
    if (!port_arg) {
        console.error("Error: Missing port configuration. Usage: rexec forward [local_port:]remote_port")
        process.exit(1)
    }

    let local_port: number
    let remote_port: number

    if (port_arg.includes(":")) {
        const parts = port_arg.split(":")
        local_port = Number.parseInt(parts[0], 10)
        remote_port = Number.parseInt(parts[1], 10)
    } else if (second_arg) {
        local_port = Number.parseInt(port_arg, 10)
        remote_port = Number.parseInt(second_arg, 10)
    } else {
        local_port = Number.parseInt(port_arg, 10)
        remote_port = local_port
    }

    if (
        !Number.isInteger(local_port) ||
        !Number.isInteger(remote_port) ||
        local_port < 1 ||
        local_port > 65535 ||
        remote_port < 1 ||
        remote_port > 65535
    ) {
        console.error(`Error: Invalid port numbers: local=${local_port}, remote=${remote_port}`)
        process.exit(1)
    }

    try {
        await run_port_forward(caller, local_port, remote_port)
    } catch (err) {
        console.error(`[rexec forward error] ${format_error(err)}`)
        process.exit(1)
    }
}

async function main(): Promise<void> {
    const raw_args = process.argv.slice(2)
    if (raw_args.length === 0) {
        print_usage()
        process.exit(0)
    }

    const parsed = parse_cli_args(raw_args)
    if (parsed.help) {
        print_usage()
        process.exit(0)
    }

    if (parsed.parse_error) {
        console.error(`Error: ${parsed.parse_error}`)
        process.exit(1)
    }

    if (parsed.unknown_command) {
        console.error(`Error: Unknown command '${parsed.unknown_command}'. Run 'rexec --help' for usage.`)
        process.exit(1)
    }

    if (!parsed.subcommand) {
        print_usage()
        process.exit(0)
    }

    if (parsed.subcommand === "node") {
        try {
            await handle_node_command(parsed)
        } catch (err) {
            console.error(`Error: ${format_error(err)}`)
            process.exit(1)
        }
        return
    }

    let target: ResolvedNodeTarget
    try {
        target = resolve_node_target({
            cli_hub_url: parsed.hub_url,
            cli_token: parsed.token,
            cli_node: parsed.node_name
        })
    } catch (err) {
        console.error(`Error: ${format_error(err)}`)
        process.exit(1)
    }

    const caller = new RexecCaller({ hub_url: target.hub_url, token: target.token })

    if (parsed.subcommand === "status") {
        await handle_status(caller, target)
        return
    }

    if (parsed.subcommand === "pull") {
        await handle_pull(caller, parsed.args[0], parsed.args[1], parsed.force, parsed.recursive)
        return
    }

    if (parsed.subcommand === "push") {
        await handle_push(caller, parsed.args[0], parsed.args[1], parsed.recursive)
        return
    }

    if (parsed.subcommand === "forward") {
        await handle_forward(caller, parsed.args[0], parsed.args[1])
        return
    }

    if (parsed.subcommand === "tty") {
        await handle_tty(caller, parsed)
        return
    }

    if (parsed.subcommand === "session") {
        await handle_session(caller, parsed)
        return
    }

    if (parsed.subcommand === "task") {
        await handle_task(caller, parsed)
        return
    }

    await handle_exec(caller, parsed)
}

main().catch((err) => {
    console.error(`[rexec fatal]`, err)
    process.exit(1)
})

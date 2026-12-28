export type CliSubcommand = "node" | "exec" | "task" | "tty" | "session" | "forward" | "pull" | "push" | "status"
export type NodeAction = "add" | "ls" | "default" | "rm" | "rename"
export type TaskAction = "list" | "status" | "logs" | "wait" | "kill"
export type SessionAction = "list" | "attach" | "kill" | "persist"

export interface ParsedCli {
    subcommand?: CliSubcommand
    unknown_command?: string
    parse_error?: string
    hub_url?: string
    token?: string
    node_name?: string
    cwd?: string
    timeout_ms?: number
    detach: boolean
    no_shell: boolean
    follow: boolean
    tail?: number
    force: boolean
    recursive: boolean
    persistent: boolean
    set_default: boolean
    check_status: boolean
    help: boolean
    node_action?: NodeAction
    task_action?: TaskAction
    session_action?: SessionAction
    args: string[]
}

const TASK_ACTIONS = new Set<TaskAction>(["list", "status", "logs", "wait", "kill"])
const SESSION_ACTIONS = new Set<SessionAction>(["list", "attach", "kill", "persist"])

function resolve_node_action(token: string): NodeAction | undefined {
    if (token === "add" || token === "ls" || token === "default" || token === "rm" || token === "rename") {
        return token
    }
    if (token === "list") return "ls"
    if (token === "remove") return "rm"
    return undefined
}

export function print_usage(): void {
    console.log(`rexec - Ultra-lightweight edge-routed remote execution engine

Usage:
  rexec node add <name> --hub <url> --token <secret> [--default]  Add or update a node
  rexec node ls [--status]               List configured nodes (alias: list)
  rexec node default [name]              Show or set the global default node
  rexec node rm <name>                   Remove a configured node (alias: remove)
  rexec node rename <old> <new>          Rename a configured node
  rexec exec [options] [--] <cmd...>     Execute a remote command (alias: run)
  rexec task list                        List detached background tasks
  rexec task status <task>               Show details for a task by id or unique prefix
  rexec task logs [options] <task>       Show or follow logs for a detached task
  rexec task wait <task>                 Wait for a task to exit and return its exit code
  rexec task kill <task>                 Kill a running detached task
  rexec tty [options] [--] [cmd...]      Open a remote PTY (default login shell) and attach
  rexec session list                     List remote PTY sessions
  rexec session attach <session>         Attach to a PTY session by id or unique prefix
  rexec session persist <session> on|off Keep a session after detach, or restore orphan TTL
  rexec session kill <session>           Kill a remote PTY session
  rexec forward [options] <port...>      Forward local port to remote agent port
  rexec pull [options] <remote> [local]  Download a file or directory from remote agent
  rexec push [options] <local> [remote]  Upload a file or directory to remote agent
  rexec status [options]                 Check connection and agent status

Options:
  -n, --node <name>  Target a configured node (or via REXEC_NODE env var / .rexec file)
  --hub <url>        Hub URL (or via REXEC_HUB env var)
  --token <secret>   Auth Token (or via REXEC_TOKEN env var)
  --cwd <dir>        Remote working directory relative to remote workspace
  --timeout <ms>     Command timeout in ms (exec default: 300000; exec -d default: none)
  -d, --detach       Run exec command in background and print task id
  -x, --no-shell     Execute command directly without a remote shell (preserve exact argv)
  -f, --follow       Follow live log output (for 'task logs')
  --tail <lines>     Show only the last N lines (for 'task logs')
  -r, --recursive    Transfer directories recursively via streaming tar (pull/push)
  -f, --force        Overwrite local target file when pulling (pull)
  --persistent       Keep a new PTY session after the local client detaches (tty)
  --default          Set as the global default node (node add)
  -s, --status       Probe live online status for each node (node ls)
  -h, --help         Show this help message

Leaving a PTY detaches the local client. The remote process keeps running.
Press Ctrl-] to detach. Exit the remote command to end the session.

Examples:
  rexec node add gpu-a100 --hub https://hub.example.com --token <secret>
  rexec node ls --status
  rexec node default gpu-a100
  rexec -n gpu-a100 exec "nvidia-smi"
  rexec exec "nvidia-smi"            # Default: run through the remote shell
  rexec run python main.py --epochs 10
  rexec exec -x -- bash -lc $'set -euo pipefail\necho hi'  # Direct argv (no remote shell)
  rexec exec -d python train.py --epochs 100
  rexec task list
  rexec task status a1b2c3d4
  rexec task logs -f --tail 50 a1b2c3d4
  rexec task wait a1b2c3d4
  rexec task kill a1b2c3d4
  rexec tty                          # Open the remote default login shell
  rexec tty codex                    # Interactive command (argv, not a shell string)
  rexec tty --persistent bash
  rexec session list
  rexec session attach a1b2c3d4
  rexec session persist a1b2c3d4 on
  rexec session kill a1b2c3d4
  rexec forward 8080                 # Forward localhost:8080 -> agent:8080
  rexec forward 9000:8000            # Forward localhost:9000 -> agent:8000
  rexec pull /content/loss.png ./loss.png
  rexec pull -r /content/sample_data ./sample_data
  rexec push ./dataset.zip /content/dataset.zip
  rexec push -r ./my_module /content/my_module
  rexec status
`)
}

function resolve_subcommand(token: string): CliSubcommand | undefined {
    if (token === "exec" || token === "run") return "exec"
    if (
        token === "node" ||
        token === "task" ||
        token === "tty" ||
        token === "session" ||
        token === "forward" ||
        token === "pull" ||
        token === "push" ||
        token === "status"
    ) {
        return token
    }
    return undefined
}

function parse_non_negative_int(raw: string, flag: string): { value?: number; error?: string } {
    if (!/^\d+$/.test(raw)) {
        return { error: `Invalid value for ${flag}: '${raw}' (expected non-negative integer)` }
    }
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
        return { error: `Invalid value for ${flag}: '${raw}'` }
    }
    return { value: parsed }
}

export function parse_cli_args(raw_args: string[]): ParsedCli {
    const result: ParsedCli = {
        detach: false,
        no_shell: false,
        follow: false,
        force: false,
        recursive: false,
        persistent: false,
        set_default: false,
        check_status: false,
        help: false,
        args: []
    }

    let pass_through = false

    const read_value = (flag: string, idx: number): { value?: string; next_idx: number } => {
        if (idx + 1 >= raw_args.length) {
            result.parse_error = `Missing value for ${flag}`
            return { next_idx: idx }
        }
        return { value: raw_args[idx + 1], next_idx: idx + 1 }
    }

    for (let i = 0; i < raw_args.length; i++) {
        const arg = raw_args[i]

        if (pass_through) {
            result.args.push(arg)
            continue
        }

        if (arg === "--") {
            if (!result.subcommand) {
                result.unknown_command = arg
                return result
            }
            pass_through = true
            continue
        }

        if (arg === "-h" || arg === "--help") {
            result.help = true
            continue
        }

        if (arg === "--hub") {
            const { value, next_idx } = read_value("--hub", i)
            if (result.parse_error) return result
            result.hub_url = value!
            i = next_idx
            continue
        }
        if (arg.startsWith("--hub=")) {
            result.hub_url = arg.slice("--hub=".length)
            continue
        }

        if (arg === "--token") {
            const { value, next_idx } = read_value("--token", i)
            if (result.parse_error) return result
            result.token = value!
            i = next_idx
            continue
        }
        if (arg.startsWith("--token=")) {
            result.token = arg.slice("--token=".length)
            continue
        }

        if (arg === "-n" || arg === "--node") {
            const { value, next_idx } = read_value(arg, i)
            if (result.parse_error) return result
            result.node_name = value!
            i = next_idx
            continue
        }
        if (arg.startsWith("--node=")) {
            result.node_name = arg.slice("--node=".length)
            continue
        }

        if (!result.subcommand) {
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}'`
                return result
            }
            const sub = resolve_subcommand(arg)
            if (!sub) {
                result.unknown_command = arg
                return result
            }
            result.subcommand = sub
            continue
        }

        if (result.subcommand === "node") {
            if (arg === "--default") {
                result.set_default = true
                continue
            }
            if (arg === "-s" || arg === "--status") {
                result.check_status = true
                continue
            }
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}' for 'rexec node'`
                return result
            }
            if (!result.node_action) {
                const action = resolve_node_action(arg)
                if (!action) {
                    result.parse_error = `Unknown node action '${arg}'. Expected: add, ls, default, rm, rename`
                    return result
                }
                result.node_action = action
                continue
            }
            result.args.push(arg)
            continue
        }

        if (result.subcommand === "exec") {
            if (arg === "-d" || arg === "--detach") {
                result.detach = true
                continue
            }
            if (arg === "-x" || arg === "--no-shell") {
                result.no_shell = true
                continue
            }
            if (arg === "--cwd") {
                const { value, next_idx } = read_value("--cwd", i)
                if (result.parse_error) return result
                result.cwd = value!
                i = next_idx
                continue
            }
            if (arg.startsWith("--cwd=")) {
                result.cwd = arg.slice("--cwd=".length)
                continue
            }
            if (arg === "--timeout") {
                const { value, next_idx } = read_value("--timeout", i)
                if (result.parse_error) return result
                const parsed = parse_non_negative_int(value!, "--timeout")
                if (parsed.error) {
                    result.parse_error = parsed.error
                    return result
                }
                result.timeout_ms = parsed.value
                i = next_idx
                continue
            }
            if (arg.startsWith("--timeout=")) {
                const parsed = parse_non_negative_int(arg.slice("--timeout=".length), "--timeout")
                if (parsed.error) {
                    result.parse_error = parsed.error
                    return result
                }
                result.timeout_ms = parsed.value
                continue
            }
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}' for 'rexec exec' (use '--' before commands starting with '-')`
                return result
            }
            result.args.push(arg)
            pass_through = true
            continue
        }

        if (result.subcommand === "tty") {
            if (arg === "--persistent") {
                result.persistent = true
                continue
            }
            if (arg === "--cwd") {
                const { value, next_idx } = read_value("--cwd", i)
                if (result.parse_error) return result
                result.cwd = value!
                i = next_idx
                continue
            }
            if (arg.startsWith("--cwd=")) {
                result.cwd = arg.slice("--cwd=".length)
                continue
            }
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}' for 'rexec tty' (use '--' before commands starting with '-')`
                return result
            }
            result.args.push(arg)
            pass_through = true
            continue
        }

        if (result.subcommand === "task") {
            if (arg === "-f" || arg === "--follow") {
                result.follow = true
                continue
            }
            if (arg === "--tail") {
                const { value, next_idx } = read_value("--tail", i)
                if (result.parse_error) return result
                const parsed = parse_non_negative_int(value!, "--tail")
                if (parsed.error) {
                    result.parse_error = parsed.error
                    return result
                }
                result.tail = parsed.value
                i = next_idx
                continue
            }
            if (arg.startsWith("--tail=")) {
                const parsed = parse_non_negative_int(arg.slice("--tail=".length), "--tail")
                if (parsed.error) {
                    result.parse_error = parsed.error
                    return result
                }
                result.tail = parsed.value
                continue
            }
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}' for 'rexec task'`
                return result
            }
            if (!result.task_action) {
                if (!TASK_ACTIONS.has(arg as TaskAction)) {
                    result.parse_error = `Unknown task action '${arg}'. Expected: list, status, logs, wait, kill`
                    return result
                }
                result.task_action = arg as TaskAction
                continue
            }
            result.args.push(arg)
            continue
        }

        if (result.subcommand === "session") {
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}' for 'rexec session'`
                return result
            }
            if (!result.session_action) {
                if (!SESSION_ACTIONS.has(arg as SessionAction)) {
                    result.parse_error = `Unknown session action '${arg}'. Expected: list, attach, persist, kill`
                    return result
                }
                result.session_action = arg as SessionAction
                continue
            }
            result.args.push(arg)
            continue
        }

        if (result.subcommand === "pull" || result.subcommand === "push") {
            if (arg === "-r" || arg === "--recursive") {
                result.recursive = true
                continue
            }
            if (result.subcommand === "pull" && (arg === "-f" || arg === "--force")) {
                result.force = true
                continue
            }
            if (arg.startsWith("-")) {
                result.parse_error = `Unknown option '${arg}' for 'rexec ${result.subcommand}'`
                return result
            }
            result.args.push(arg)
            continue
        }

        if (arg.startsWith("-")) {
            result.parse_error = `Unknown option '${arg}' for 'rexec ${result.subcommand}'`
            return result
        }
        result.args.push(arg)
    }

    return result
}

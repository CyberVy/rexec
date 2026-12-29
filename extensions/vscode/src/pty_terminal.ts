import * as vscode from "vscode"
import type { PtyConnection, PtySessionInfo } from "@caller/sdk"
import type { CallerPool } from "./caller_pool"
import { format_bytes, format_pty_ttl } from "./format"
import type { RemoteNode } from "./types"

const TTY_SCREEN_RESET =
    "\x1b[?2026l" +
    "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1015l" +
    "\x1b[?1004l" +
    "\x1b[?2004l" +
    "\x1b[?1l\x1b>" +
    "\x1b[<u" +
    "\x1b[?1047l\x1b[?47l" +
    "\x1b[?25h" +
    "\x1b[0m" +
    "\x1b[!p\x1b[r\x1b[2J\x1b[H"

const ESC = String.fromCharCode(0x1b)
const BEL = String.fromCharCode(0x07)

const TERMINAL_QUERY_REGEX = new RegExp(
    `${ESC}(?:Z|\\[(?:(?:[>=]?0?)c|\\??\\d+n|\\??\\d*\\$p|(?:11|13|14|15|16|18|19|20|21)(?:;\\d+)*t|>0?q|\\?u|\\?\\d*m|[01]?x|\\*y)|\\](?:(?:4;\\d+|10|11|12|17|19|21|52;[cps]*);\\?(?:${BEL}|${ESC}\\\\)))`,
    "g"
)

function strip_replay_queries(text: string): string {
    return text.replace(TERMINAL_QUERY_REGEX, "")
}

class RexecPseudoterminal implements vscode.Pseudoterminal {
    private readonly write_emitter = new vscode.EventEmitter<string>()
    private readonly close_emitter = new vscode.EventEmitter<number | void>()
    private readonly name_emitter = new vscode.EventEmitter<string>()

    public readonly onDidWrite = this.write_emitter.event
    public readonly onDidClose = this.close_emitter.event
    public readonly onDidChangeName = this.name_emitter.event

    private readonly encoder = new TextEncoder()
    private decoder = new TextDecoder("utf-8", { fatal: false })
    private connection: PtyConnection | null = null
    private unsubscribes: Array<() => void> = []
    private pending_input: Uint8Array[] = []
    private is_ready = false
    private closed_locally = false
    private awaiting_key_to_close = false

    public constructor(
        private readonly node: RemoteNode,
        private readonly callers: CallerPool,
        private readonly session_id?: string
    ) {}

    public open(initial_dimensions: vscode.TerminalDimensions | undefined): void {
        const cols = initial_dimensions?.columns && initial_dimensions.columns > 0 ? initial_dimensions.columns : 80
        const rows = initial_dimensions?.rows && initial_dimensions.rows > 0 ? initial_dimensions.rows : 24

        const action_label = this.session_id
            ? `Attaching to ${this.node.name} (${this.session_id.slice(0, 8)})`
            : `Connecting to ${this.node.name}`
        this.write_emitter.fire(`\x1b[90m[rexec] ${action_label}...\x1b[0m\r\n`)

        const connection = this.callers.get(this.node).connect_pty({
            session_id: this.session_id,
            cols,
            rows,
            term: "xterm-256color"
        })
        this.connection = connection

        this.unsubscribes.push(
            connection.on_reset(() => {
                this.decoder = new TextDecoder("utf-8", { fatal: false })
                this.write_emitter.fire(TTY_SCREEN_RESET)
            }),
            connection.on_data((data, replay_bytes) => {
                if (data.byteLength === 0) {
                    return
                }
                if (replay_bytes <= 0) {
                    const text = this.decoder.decode(data, { stream: true })
                    if (text) {
                        this.write_emitter.fire(text)
                    }
                    return
                }

                const replay_slice = replay_bytes === data.byteLength ? data : data.subarray(0, replay_bytes)
                const live_slice = replay_bytes === data.byteLength ? null : data.subarray(replay_bytes)
                if (replay_slice.byteLength > 0) {
                    const replay_text = strip_replay_queries(this.decoder.decode(replay_slice, { stream: true }))
                    if (replay_text) {
                        this.write_emitter.fire(replay_text)
                    }
                }
                if (live_slice && live_slice.byteLength > 0) {
                    const live_text = this.decoder.decode(live_slice, { stream: true })
                    if (live_text) {
                        this.write_emitter.fire(live_text)
                    }
                }
            }),
            connection.on_status((event) => {
                if (this.closed_locally) {
                    return
                }
                if (event.status === "connecting" && event.attempt && event.attempt > 0) {
                    this.write_emitter.fire(
                        `\r\n\x1b[33m[rexec] Reconnecting to ${this.node.name} (attempt ${event.attempt})...\x1b[0m\r\n`
                    )
                } else if (event.status === "connected" && event.session_id) {
                    this.name_emitter.fire(`Rexec PTY: ${this.node.name} (${event.session_id.slice(0, 8)})`)
                } else if (event.status === "exited") {
                    const code = event.exit_code ?? 0
                    this.write_emitter.fire(`\r\n\x1b[90m[rexec] Remote shell exited (code ${code})\x1b[0m\r\n`)
                    this.close_emitter.fire(code)
                } else if (event.status === "detached") {
                    this.write_emitter.fire("\r\n\x1b[33m[rexec] Session detached.\x1b[0m\r\n")
                    this.close_emitter.fire(0)
                } else if (event.status === "error") {
                    const reason = event.error || "PTY connection failed"
                    this.write_emitter.fire(`\r\n\x1b[31m[rexec] ${reason}\x1b[0m\r\n`)
                    this.write_emitter.fire("\x1b[90m[Press any key to close]\x1b[0m\r\n")
                    this.awaiting_key_to_close = true
                }
            })
        )

        void connection.ready.then(
            (sid) => {
                if (this.closed_locally) {
                    return
                }
                this.is_ready = true
                this.name_emitter.fire(`Rexec PTY: ${this.node.name} (${sid.slice(0, 8)})`)
                for (const chunk of this.pending_input.splice(0)) {
                    connection.send(chunk)
                }
            },
            () => {
                // Handled by on_status error callback
            }
        )
    }

    public handleInput(data: string): void {
        if (this.awaiting_key_to_close) {
            this.close_emitter.fire(1)
            return
        }
        const bytes = this.encoder.encode(data)
        if (this.is_ready && this.connection) {
            this.connection.send(bytes)
        } else {
            this.pending_input.push(bytes)
        }
    }

    public setDimensions(dimensions: vscode.TerminalDimensions): void {
        if (dimensions.columns > 0 && dimensions.rows > 0) {
            this.connection?.resize(dimensions.columns, dimensions.rows)
        }
    }

    public close(): void {
        if (this.closed_locally) {
            return
        }
        this.closed_locally = true
        for (const unsubscribe of this.unsubscribes.splice(0)) {
            unsubscribe()
        }
        this.connection?.detach()
        this.connection = null
        this.pending_input.length = 0
        this.write_emitter.dispose()
        this.close_emitter.dispose()
        this.name_emitter.dispose()
    }
}

export function open_remote_pty(node: RemoteNode, callers: CallerPool, session_id?: string): vscode.Terminal {
    const pty = new RexecPseudoterminal(node, callers, session_id)
    const initial_name = session_id ? `Rexec PTY: ${node.name} (${session_id.slice(0, 8)})` : `Rexec PTY: ${node.name}`
    const terminal = vscode.window.createTerminal({
        name: initial_name,
        pty,
        iconPath: new vscode.ThemeIcon("vm-active")
    })
    terminal.show()
    return terminal
}

interface PtySessionPickItem extends vscode.QuickPickItem {
    session?: PtySessionInfo
    create_new?: boolean
}

const KILL_SESSION_BUTTON: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("trash"),
    tooltip: "Terminate remote PTY session"
}

function build_session_items(sessions: PtySessionInfo[]): PtySessionPickItem[] {
    const items: PtySessionPickItem[] = sessions.map((session) => {
        const icon = session.status === "attached" ? "$(vm-active)" : "$(debug-disconnect)"
        const command_label = session.command || "shell"
        const detail_parts = [session.status, format_pty_ttl(session), `buf ${format_bytes(session.buffered_bytes)}`]
        if (session.cwd) {
            detail_parts.push(session.cwd)
        }
        return {
            label: `${icon} ${session.session_id.slice(0, 8)} · ${command_label}`,
            description: detail_parts.join(" · "),
            session,
            buttons: [KILL_SESSION_BUTTON]
        }
    })

    items.push({
        label: "$(add) Start New Remote Shell (PTY)",
        description: "Open a fresh interactive shell on this node",
        create_new: true
    })
    return items
}

export async function prompt_attach_pty(node: RemoteNode, callers: CallerPool): Promise<void> {
    let sessions: PtySessionInfo[]
    try {
        sessions = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `Rexec: Loading PTY sessions on ${node.name}...`,
                cancellable: false
            },
            () => callers.get(node).list_ptys()
        )
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Failed to list PTY sessions on ${node.name}: ${msg}`)
        return
    }

    const quick_pick = vscode.window.createQuickPick<PtySessionPickItem>()
    quick_pick.title = `Remote PTY Sessions [${node.name}]`
    quick_pick.placeholder =
        sessions.length > 0
            ? "Select a session to attach, or start a new shell"
            : "No existing PTY sessions — start a new shell"
    quick_pick.items = build_session_items(sessions)

    quick_pick.onDidTriggerItemButton(async (event) => {
        const target = event.item.session
        if (!target) {
            return
        }
        quick_pick.busy = true
        try {
            await callers.get(node).kill_pty(target.session_id)
            sessions = sessions.filter((item) => item.session_id !== target.session_id)
            quick_pick.items = build_session_items(sessions)
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err)
            void vscode.window.showErrorMessage(`Failed to terminate PTY session: ${msg}`)
        } finally {
            quick_pick.busy = false
        }
    })

    quick_pick.onDidAccept(() => {
        const selected = quick_pick.selectedItems[0]
        quick_pick.hide()
        if (!selected) {
            return
        }
        if (selected.create_new) {
            open_remote_pty(node, callers)
        } else if (selected.session) {
            open_remote_pty(node, callers, selected.session.session_id)
        }
    })

    quick_pick.onDidHide(() => {
        quick_pick.dispose()
    })

    quick_pick.show()
}

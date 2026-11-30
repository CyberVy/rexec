"use client"

import {
    X,
    ChevronDown,
    ArrowLeft,
    Play,
    Plus,
    Trash2,
    RefreshCw,
    Keyboard,
    Folder,
    File,
    FolderUp,
    MapPin,
    Copy,
    Check,
    MoreHorizontal,
    Power
} from "lucide-react"
import { useState, useRef, useCallback } from "react"
import { Terminal } from "@xterm/xterm"
import { useController } from "@/components/hooks"
import {
    Badge,
    Button,
    EmptyState,
    FullscreenSheet,
    HorizontalScroller,
    ListRow,
    Menu,
    Popover,
    SectionHeader,
    Text,
    view_switcher_controller
} from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"
import { session_controller } from "@/core/controllers/session_controller"
import { extract_buffer_plain_text, format_paste_payload } from "@/core/terminal_buffer"
import { format_entry_size } from "@/core/workspace"
import { TerminalShortcutBar } from "../shortcuts"
import { TerminalSurface } from "./TerminalSurface"
import type { TerminalSurfaceActions } from "./TerminalSurface"

function format_display_path(cwd: string | null): string {
    if (!cwd) return "Workspace"
    const segments = cwd.split("/").filter(Boolean)
    if (segments.length <= 2) return cwd
    return `.../${segments.slice(-2).join("/")}`
}

interface AccessoryKey {
    label: string
    payload: string
    app_cursor_payload?: string
    title?: string
}

const ACCESSORY_KEYS: AccessoryKey[] = [
    { label: "ESC", payload: "\x1b", title: "Escape" },
    { label: "TAB", payload: "\t", title: "Tab" },
    { label: "ENTER", payload: "\r", title: "Enter" },
    { label: "DEL", payload: "\x7f", title: "Delete" },
    { label: "^C", payload: "\x03", title: "Interrupt (SIGINT)" },
    { label: "←", payload: "\x1b[D", app_cursor_payload: "\x1bOD", title: "Left" },
    { label: "→", payload: "\x1b[C", app_cursor_payload: "\x1bOC", title: "Right" },
    { label: "↑", payload: "\x1b[A", app_cursor_payload: "\x1bOA", title: "Up" },
    { label: "↓", payload: "\x1b[B", app_cursor_payload: "\x1bOB", title: "Down" },
    { label: "^D", payload: "\x04", title: "EOF (Exit)" },
    { label: "^Z", payload: "\x1a", title: "Suspend (SIGTSTP)" },
    { label: "^L", payload: "\x0c", title: "Clear Screen" },
    { label: "HOME", payload: "\x1b[H", title: "Line Start" },
    { label: "END", payload: "\x1b[F", title: "Line End" },
    { label: "PGUP", payload: "\x1b[5~", title: "Page Up" },
    { label: "PGDN", payload: "\x1b[6~", title: "Page Down" },
    { label: "|", payload: "|", title: "Pipe" },
    { label: "~", payload: "~", title: "Tilde" },
    { label: "/", payload: "/", title: "Slash" },
    { label: "-", payload: "-", title: "Dash" },
    { label: "_", payload: "_", title: "Underscore" }
]

export function TerminalView() {
    const term_ref = useRef<Terminal | null>(null)
    const cursor_visible_ref = useRef(true)
    const surface_actions_ref = useRef<TerminalSurfaceActions | null>(null)
    const [is_sessions_modal_open, set_is_sessions_modal_open] = useState(false)
    const [is_workspace_modal_open, set_is_workspace_modal_open] = useState(false)
    const [is_accessory_bar_open, set_is_accessory_bar_open] = useState(true)
    const [is_actions_menu_open, set_is_actions_menu_open] = useState(false)
    const [is_buffer_copied, set_is_buffer_copied] = useState(false)

    const get_terminal = useCallback(() => term_ref.current, [])
    const is_cursor_visible = useCallback(() => cursor_visible_ref.current, [])
    const register_surface_actions = useCallback((actions: TerminalSurfaceActions | null) => {
        surface_actions_ref.current = actions
    }, [])

    const handle_terminal_resize = useCallback((cols: number, rows: number) => {
        const term = term_ref.current
        if (!term || cols <= 0 || rows <= 0) return
        if (term.cols === cols && term.rows === rows) return
        try {
            term.resize(cols, rows)
        } catch {
            // Ignore resize race
        }
    }, [])

    const handle_open_sessions_modal = useCallback(() => {
        void pty_controller.refresh_sessions()
        view_switcher_controller.hide_toolbar()
        set_is_sessions_modal_open(true)
    }, [])

    const handle_close_sessions_modal = useCallback(() => {
        view_switcher_controller.show_toolbar()
        set_is_sessions_modal_open(false)
    }, [])

    const handle_open_workspace_modal = useCallback(() => {
        void pty_controller.load_directory(pty_controller.state.cwd ?? undefined)
        view_switcher_controller.hide_toolbar()
        set_is_workspace_modal_open(true)
    }, [])

    const handle_close_workspace_modal = useCallback(() => {
        view_switcher_controller.show_toolbar()
        set_is_workspace_modal_open(false)
    }, [])

    const [command_input, set_command_input] = useState("")
    const [command_history, set_command_history] = useState<string[]>([])
    const [history_index, set_history_index] = useState(-1)
    const command_draft_ref = useRef("")
    const command_input_ref = useRef<HTMLInputElement>(null)

    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const is_connected = pty_state.status === "connected"
    const detached_sessions = pty_state.sessions.filter((s) => s.status === "detached")

    const session_state = useController(session_controller, {
        events: ["change", "status_change"]
    })

    const attach_terminal_engine = useCallback((anchor: HTMLSpanElement | null) => {
        if (!anchor) return

        // Headless VT100/ANSI state machine; all rendering is handled by TerminalSurface.
        const term = new Terminal({
            scrollback: 2000
        })
        term_ref.current = term
        cursor_visible_ref.current = true

        // Replay is a transcript. Parsing it makes xterm answer old queries, and
        // those answers are delivered on the same channel as keystrokes.
        let replay_writes = 0
        let pending_resets = 0
        const remove_data_listener = pty_controller.on_data((bytes, replay_bytes) => {
            if (replay_bytes <= 0) {
                term.write(bytes)
                return
            }
            const replay = replay_bytes === bytes.byteLength ? bytes : bytes.subarray(0, replay_bytes)
            const rest = replay_bytes === bytes.byteLength ? null : bytes.subarray(replay_bytes)
            replay_writes += 1
            term.write(replay, () => {
                replay_writes -= 1
            })
            if (rest && rest.byteLength > 0) term.write(rest)
        })

        const on_pty_reset = () => {
            pending_resets += 1
            cursor_visible_ref.current = true
            term.reset()
            // Barrier in WriteBuffer so trailing queued chunks and incomplete escape states clear before new session output.
            term.write("\x18\x1bc", () => {
                pending_resets -= 1
            })
        }
        pty_controller.addEventListener("reset", on_pty_reset)

        const on_data_sub = term.onData((data) => {
            if (replay_writes > 0) return
            pty_controller.send(data)
        })

        // Wire terminal resize to PTY
        const on_resize_sub = term.onResize(({ cols, rows }) => {
            pty_controller.resize(cols, rows)
        })

        // Wire OSC 7 current working directory notifications
        const osc7_sub = term.parser.registerOscHandler(7, (data) => {
            if (pending_resets > 0) return true
            pty_controller.update_cwd_from_osc7(data)
            return true
        })

        // Track DECTCEM cursor visibility so TUIs hiding the cursor don't leave a ghost block.
        const hide_cursor_sub = term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
            if (params.includes(25)) cursor_visible_ref.current = false
            return false
        })
        const show_cursor_sub = term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
            if (params.includes(25)) cursor_visible_ref.current = true
            return false
        })

        return () => {
            remove_data_listener()
            pty_controller.removeEventListener("reset", on_pty_reset)
            on_data_sub.dispose()
            on_resize_sub.dispose()
            osc7_sub.dispose()
            hide_cursor_sub.dispose()
            show_cursor_sub.dispose()
            term.dispose()
            term_ref.current = null
        }
    }, [])

    const handle_connect = () => {
        const cols = term_ref.current?.cols ?? 80
        const rows = term_ref.current?.rows ?? 24
        void pty_controller.connect({ cols, rows })
    }

    const handle_disconnect = () => {
        pty_controller.disconnect()
    }

    const handle_clear = () => {
        term_ref.current?.clear()
        surface_actions_ref.current?.refresh()
    }

    const handle_copy_buffer = async () => {
        const term = term_ref.current
        if (!term) return
        const content = extract_buffer_plain_text(term)
        if (!content) return
        try {
            await navigator.clipboard.writeText(content)
            set_is_buffer_copied(true)
            setTimeout(() => set_is_buffer_copied(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_command_submit = (e: React.FormEvent) => {
        e.preventDefault()
        if (!is_connected) return
        const trimmed = command_input
        if (!trimmed) return
        pty_controller.send(trimmed + "\r")
        set_command_history((prev) => [trimmed, ...prev.filter((c) => c !== trimmed)].slice(0, 50))
        set_history_index(-1)
        command_draft_ref.current = ""
        set_command_input("")
    }

    const handle_command_keydown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === "ArrowUp") {
            e.preventDefault()
            if (command_history.length === 0) return
            const next_index = Math.min(history_index + 1, command_history.length - 1)
            if (history_index === -1) {
                command_draft_ref.current = command_input
            }
            set_history_index(next_index)
            set_command_input(command_history[next_index] ?? "")
        } else if (e.key === "ArrowDown") {
            e.preventDefault()
            if (history_index <= 0) {
                set_history_index(-1)
                set_command_input(command_draft_ref.current)
                return
            }
            const next_index = history_index - 1
            set_history_index(next_index)
            set_command_input(command_history[next_index] ?? "")
        }
    }

    const handle_paste_event = (e: React.ClipboardEvent<HTMLInputElement>) => {
        const text = e.clipboardData.getData("text")
        if (text.includes("\n")) {
            if (!is_connected) return
            e.preventDefault()
            pty_controller.send(format_paste_payload(text, Boolean(term_ref.current?.modes.bracketedPasteMode)))
        }
    }

    return (
        <div className="flex flex-col h-[calc(100vh-env(safe-area-inset-top))] p-4 gap-2 pb-24 min-h-0">
            <span ref={attach_terminal_engine} className="hidden" aria-hidden="true" />

            {/* Compact Single-Row Terminal Top Control Bar */}
            <div className="flex flex-col gap-1 px-1.5 py-1 rounded-lg bg-ui-fill-subtle border border-ui-border text-xs font-mono shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                    {/* Status + Session Picker */}
                    <Button
                        variant="outline"
                        shape="none"
                        onClick={handle_open_sessions_modal}
                        title={
                            pty_state.session_id
                                ? `Status: ${pty_state.status} • Session: ${pty_state.session_id}`
                                : `Status: ${pty_state.status} • ${pty_state.sessions.length} sessions`
                        }
                        className="h-7 px-2 rounded-md text-[11px] shrink-0 text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <span
                                className={`size-2 rounded-full shrink-0 ${
                                    pty_state.status === "connected"
                                        ? "bg-emerald-500 animate-pulse"
                                        : pty_state.status === "connecting"
                                          ? "bg-amber-400 animate-pulse"
                                          : "bg-foreground/40"
                                }`}
                            />
                            <Text variant="footnote" tone="inherit" mono truncate>
                                {pty_state.status === "connecting"
                                    ? "Connecting"
                                    : pty_state.session_id
                                      ? pty_state.session_id.slice(0, 6)
                                      : `Sessions (${pty_state.sessions.length})`}
                            </Text>
                            <ChevronDown className="size-3 shrink-0 opacity-70" />
                        </span>
                    </Button>

                    {/* Workspace Picker */}
                    <Button
                        variant="ghost"
                        shape="none"
                        onClick={handle_open_workspace_modal}
                        disabled={!session_state.agent_online && !pty_state.cwd}
                        title={pty_state.cwd ? `Current workspace: ${pty_state.cwd}` : "Browse workspace folder"}
                        className="flex-1 min-w-0 overflow-hidden h-7 px-2 rounded-md text-[11px] text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <span className="flex w-full min-w-0 items-center gap-1.5">
                            <Folder className="size-3 shrink-0" />
                            <Text variant="footnote" tone="inherit" mono truncate>
                                {format_display_path(pty_state.cwd)}
                            </Text>
                        </span>
                    </Button>

                    {/* Right Action Controls */}
                    <div className="flex items-center gap-1 shrink-0">
                        {pty_state.status === "disconnected" && (
                            <Button
                                variant="unstyled"
                                onClick={handle_connect}
                                disabled={!session_state.agent_online}
                                title="Connect terminal session"
                                className="h-7 px-2 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-[11px]"
                            >
                                <span className="inline-flex items-center gap-1">
                                    <Play className="size-3" />
                                    <Text variant="footnote" weight="medium" tone="inherit" mono>
                                        Connect
                                    </Text>
                                </span>
                            </Button>
                        )}

                        <Button
                            variant="unstyled"
                            onClick={() => set_is_accessory_bar_open((prev) => !prev)}
                            aria-label={is_accessory_bar_open ? "Hide virtual keys" : "Show virtual keys"}
                            aria-pressed={is_accessory_bar_open}
                            title={is_accessory_bar_open ? "Hide virtual keys" : "Show virtual keys"}
                            className={`size-7 rounded-md ${
                                is_accessory_bar_open
                                    ? "bg-ui-fill-active text-ui-label-strong"
                                    : "text-ui-label-secondary hover:text-ui-label-strong hover:bg-ui-fill-hover"
                            }`}
                        >
                            <Keyboard className="size-3.5" />
                        </Button>

                        <Popover
                            open={is_actions_menu_open}
                            on_close={() => set_is_actions_menu_open(false)}
                            panel_class_name="right-0 top-full mt-1.5 w-44 origin-top-right"
                            trigger={
                                <Button
                                    variant="ghost"
                                    shape="none"
                                    onClick={() => set_is_actions_menu_open((prev) => !prev)}
                                    aria-label="Terminal actions"
                                    aria-expanded={is_actions_menu_open}
                                    title="More terminal actions"
                                    className="size-7 rounded-md text-ui-label-secondary hover:text-ui-label-strong"
                                >
                                    {is_buffer_copied ? (
                                        <Check className="size-3.5" />
                                    ) : (
                                        <MoreHorizontal className="size-3.5" />
                                    )}
                                </Button>
                            }
                        >
                            <Menu
                                sections={[
                                    {
                                        key: "terminal",
                                        items: [
                                            {
                                                key: "copy",
                                                label: is_buffer_copied ? "Copied" : "Copy Output",
                                                icon: is_buffer_copied ? (
                                                    <Check className="size-3.5" />
                                                ) : (
                                                    <Copy className="size-3.5" />
                                                ),
                                                on_click: () => {
                                                    void handle_copy_buffer()
                                                    set_is_actions_menu_open(false)
                                                }
                                            },
                                            {
                                                key: "clear",
                                                label: "Clear Terminal",
                                                icon: <Trash2 className="size-3.5" />,
                                                on_click: () => {
                                                    handle_clear()
                                                    set_is_actions_menu_open(false)
                                                }
                                            }
                                        ]
                                    },
                                    {
                                        key: "connection",
                                        items:
                                            pty_state.status === "connected" || pty_state.status === "connecting"
                                                ? [
                                                      {
                                                          key: "disconnect",
                                                          label: "Disconnect",
                                                          icon: <Power className="size-3.5" />,
                                                          tone: "destructive",
                                                          on_click: () => {
                                                              handle_disconnect()
                                                              set_is_actions_menu_open(false)
                                                          }
                                                      }
                                                  ]
                                                : [
                                                      {
                                                          key: "connect",
                                                          label: "Connect",
                                                          icon: <Play className="size-3.5" />,
                                                          disabled: !session_state.agent_online,
                                                          on_click: () => {
                                                              handle_connect()
                                                              set_is_actions_menu_open(false)
                                                          }
                                                      }
                                                  ]
                                    }
                                ]}
                                className="font-mono"
                            />
                        </Popover>
                    </div>
                </div>

                {/* Conditional Status Notice (Error / Exit Code) */}
                {(pty_state.exit_code !== null || pty_state.error) && (
                    <div className="flex items-center gap-2 px-1.5 pt-1 border-t border-ui-separator min-w-0">
                        {pty_state.exit_code !== null && (
                            <Text variant="footnote" tone="inherit" mono className="text-amber-500 shrink-0">
                                Exited with code {pty_state.exit_code}
                            </Text>
                        )}
                        {pty_state.error && (
                            <Text variant="footnote" tone="inherit" mono truncate className="text-red-400">
                                {pty_state.error}
                            </Text>
                        )}
                    </div>
                )}
            </div>

            {/* Unified Styled DOM Terminal Container */}
            <div className="flex-1 min-h-0 relative rounded-xl overflow-hidden border border-ui-border bg-background shadow-inner">
                <TerminalSurface
                    get_terminal={get_terminal}
                    is_cursor_visible={is_cursor_visible}
                    on_resize_terminal={handle_terminal_resize}
                    register_actions={register_surface_actions}
                    padding_className="px-3 py-2.5"
                />

                {pty_state.status === "disconnected" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-ui-surface-sheet backdrop-blur-xs gap-3.5 z-10 p-4">
                        <Text as="div" variant="body" weight="medium" mono>
                            Interactive Remote Terminal (PTY)
                        </Text>

                        {detached_sessions.length > 0 ? (
                            <div className="flex flex-col items-center gap-2.5 max-w-sm w-full">
                                <SectionHeader
                                    title="Detached Sessions"
                                    count={detached_sessions.length}
                                    className="w-full font-mono"
                                />
                                <div className="w-full space-y-2">
                                    {detached_sessions.slice(0, 3).map((s) => (
                                        <ListRow
                                            key={s.session_id}
                                            size="sm"
                                            variant="filled"
                                            leading={<span className="size-2 rounded-full bg-amber-400" />}
                                            title={
                                                <span className="inline-flex max-w-full items-center gap-2">
                                                    <Text
                                                        variant="caption"
                                                        weight="medium"
                                                        tone="inherit"
                                                        mono
                                                        truncate
                                                    >
                                                        {s.command || "shell"}
                                                    </Text>
                                                    <Text variant="footnote" tone="secondary" mono className="shrink-0">
                                                        ({s.session_id.slice(0, 6)})
                                                    </Text>
                                                </span>
                                            }
                                            trailing={
                                                <Button
                                                    variant="unstyled"
                                                    onClick={() =>
                                                        void pty_controller.connect({ session_id: s.session_id })
                                                    }
                                                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-ui-label-overlay font-medium text-xs shrink-0"
                                                >
                                                    Resume
                                                </Button>
                                            }
                                            className="border border-ui-border"
                                        />
                                    ))}
                                </div>
                                <div className="flex items-center gap-2 mt-1">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        shape="none"
                                        onClick={handle_connect}
                                        disabled={!session_state.agent_online}
                                        className="rounded-lg font-mono"
                                    >
                                        New Shell Session
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <Button
                                variant="unstyled"
                                onClick={handle_connect}
                                disabled={!session_state.agent_online}
                                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-xs font-mono shadow-lg"
                            >
                                <span className="inline-flex items-center gap-2">
                                    <Play className="size-3" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        {session_state.agent_online
                                            ? "Open Terminal Session"
                                            : "Waiting for Agent to Connect..."}
                                    </Text>
                                </span>
                            </Button>
                        )}
                    </div>
                )}
            </div>

            {/* Terminal Shortcut Chips Bar */}
            <TerminalShortcutBar disabled={!is_connected} />

            {/* Zero-latency Command Input Bar */}
            <form
                onSubmit={handle_command_submit}
                className="shrink-0 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-ui-fill-subtle border border-ui-border text-xs font-mono"
            >
                <Text variant="caption" weight="bold" tone="secondary" mono className="select-none shrink-0">
                    $
                </Text>
                <input
                    ref={command_input_ref}
                    type="text"
                    value={command_input}
                    onChange={(e) => {
                        set_command_input(e.target.value)
                        if (history_index !== -1) {
                            set_history_index(-1)
                        }
                    }}
                    onKeyDown={handle_command_keydown}
                    onPaste={handle_paste_event}
                    placeholder={
                        is_connected
                            ? "Type command or paste..."
                            : pty_state.status === "connecting"
                              ? "Connecting terminal (type to draft)..."
                              : "Terminal disconnected (type to draft)..."
                    }
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="flex-1 bg-transparent border-none outline-hidden text-foreground placeholder:text-muted-foreground text-xs font-mono min-w-0"
                />
                <Button
                    type="submit"
                    disabled={!is_connected || !command_input.trim()}
                    className="px-2.5 py-1 rounded bg-foreground text-background font-medium text-xs hover:opacity-90 disabled:opacity-25 disabled:pointer-events-none shrink-0 transition"
                >
                    Send
                </Button>
            </form>

            {/* Accessory Virtual Keys Bar */}
            {is_accessory_bar_open && (
                <HorizontalScroller className="shrink-0 items-center gap-1.5 py-1 px-1.5 rounded-lg bg-ui-fill-subtle border border-ui-border text-xs font-mono">
                    {ACCESSORY_KEYS.map((key) => (
                        <Button
                            key={key.label}
                            type="button"
                            variant="unstyled"
                            title={key.title}
                            disabled={!is_connected}
                            onPointerDown={(e) => e.preventDefault()}
                            onClick={() => {
                                if (!is_connected) return
                                const use_app_cursor = Boolean(term_ref.current?.modes.applicationCursorKeysMode)
                                const payload =
                                    use_app_cursor && key.app_cursor_payload ? key.app_cursor_payload : key.payload
                                pty_controller.send(payload)
                            }}
                            className="px-2.5 py-1 rounded bg-ui-fill-hover hover:bg-ui-fill-solid/15 active:bg-ui-fill-solid/25 text-foreground font-medium shrink-0 disabled:opacity-40 disabled:pointer-events-none"
                        >
                            {key.label}
                        </Button>
                    ))}
                </HorizontalScroller>
            )}

            {/* Sessions Management Fullscreen Modal */}
            <FullscreenSheet
                open={is_sessions_modal_open}
                on_close={handle_close_sessions_modal}
                duration={250}
                className="pt-[max(env(safe-area-inset-top),10px)] pb-[max(env(safe-area-inset-bottom),10px)] pl-[max(env(safe-area-inset-left),10px)] pr-[max(env(safe-area-inset-right),10px)]"
            >
                <div className="flex flex-col w-full h-full">
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-2 pb-3 flex items-center justify-between border-b border-ui-border shrink-0">
                        <div className="flex items-center gap-2.5">
                            <Text variant="headline" mono>
                                Terminal Sessions
                            </Text>
                            <Badge tone="subtle" shape="pill" mono className="border border-ui-border px-2 text-[11px]">
                                {pty_state.sessions.length} Available
                            </Badge>
                        </div>
                        <div className="flex items-center gap-2">
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                onClick={() => void pty_controller.refresh_sessions()}
                                disabled={pty_state.is_listing}
                                title="Refresh sessions"
                                className="rounded-lg"
                            >
                                <RefreshCw className={`size-4 ${pty_state.is_listing ? "animate-spin" : ""}`} />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                onClick={handle_close_sessions_modal}
                                className="rounded-lg"
                                title="Close"
                            >
                                <X className="size-5" />
                            </Button>
                        </div>
                    </div>

                    {/* List */}
                    <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-none no-scrollbar">
                        <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-4 space-y-2.5 font-mono text-xs">
                            {pty_state.sessions.length === 0 ? (
                                <EmptyState
                                    title="No active or detached sessions on remote agent."
                                    className="rounded-xl border border-dashed border-ui-border font-mono"
                                />
                            ) : (
                                pty_state.sessions.map((s) => {
                                    const is_current =
                                        s.session_id === pty_state.session_id && pty_state.status === "connected"
                                    const time_left_min = Math.max(
                                        0,
                                        Math.ceil((s.remaining_ttl_ms ?? s.orphan_ttl_ms) / 60000)
                                    )
                                    return (
                                        <ListRow
                                            key={s.session_id}
                                            size="md"
                                            variant={is_current ? "plain" : "filled"}
                                            leading={
                                                <span
                                                    className={`size-2 rounded-full ${
                                                        s.status === "attached" ? "bg-emerald-500" : "bg-amber-400"
                                                    }`}
                                                />
                                            }
                                            title={
                                                <span className="inline-flex max-w-full items-center gap-2">
                                                    <Text variant="caption" weight="bold" tone="inherit" mono truncate>
                                                        {s.command || "shell"}
                                                    </Text>
                                                    <Text variant="footnote" tone="secondary" mono className="shrink-0">
                                                        ({s.session_id.slice(0, 8)})
                                                    </Text>
                                                    {is_current && (
                                                        <Badge
                                                            tone="custom"
                                                            className="bg-emerald-500/20 text-emerald-400"
                                                        >
                                                            Active
                                                        </Badge>
                                                    )}
                                                    {s.persistent && (
                                                        <Badge tone="subtle" className="border border-ui-border">
                                                            Persistent
                                                        </Badge>
                                                    )}
                                                </span>
                                            }
                                            subtitle={
                                                <Text
                                                    variant="footnote"
                                                    tone="inherit"
                                                    mono
                                                    className="inline-flex items-center gap-2"
                                                >
                                                    <span className="capitalize">{s.status}</span>
                                                    {s.persistent ? (
                                                        <>
                                                            <span>•</span>
                                                            <span>No TTL</span>
                                                        </>
                                                    ) : s.status === "detached" ? (
                                                        <>
                                                            <span>•</span>
                                                            <span>~{time_left_min}m TTL left</span>
                                                        </>
                                                    ) : null}
                                                    {s.buffered_bytes > 0 && (
                                                        <>
                                                            <span>•</span>
                                                            <span>
                                                                {Math.round(s.buffered_bytes / 1024)} KB buffered
                                                            </span>
                                                        </>
                                                    )}
                                                </Text>
                                            }
                                            trailing={
                                                <div className="flex items-center gap-1.5">
                                                    <Button
                                                        variant={s.persistent ? "secondary" : "outline"}
                                                        size="icon"
                                                        shape="none"
                                                        onClick={() =>
                                                            void pty_controller.set_session_persistent(
                                                                s.session_id,
                                                                !s.persistent
                                                            )
                                                        }
                                                        title={
                                                            s.persistent
                                                                ? "Disable persistence (restore 10m orphan TTL)"
                                                                : "Enable persistence (keep alive indefinitely)"
                                                        }
                                                        className={`size-7 rounded-lg font-mono ${
                                                            s.persistent
                                                                ? "border-ui-border-strong bg-ui-fill-active! font-medium"
                                                                : "text-ui-label-secondary hover:text-ui-label-strong"
                                                        }`}
                                                    >
                                                        <MapPin className="size-3" />
                                                    </Button>
                                                    {!is_current && (
                                                        <Button
                                                            variant="primary"
                                                            size="xs"
                                                            shape="none"
                                                            onClick={() => {
                                                                void pty_controller.switch_session(s.session_id)
                                                                handle_close_sessions_modal()
                                                            }}
                                                            className="rounded-lg font-mono"
                                                        >
                                                            Attach
                                                        </Button>
                                                    )}
                                                    <Button
                                                        variant="outline"
                                                        size="icon"
                                                        shape="none"
                                                        onClick={() => void pty_controller.kill_session(s.session_id)}
                                                        title="Kill session process"
                                                        className="size-7 rounded-lg text-ui-label-secondary hover:bg-red-500/10! hover:text-red-400"
                                                    >
                                                        <Trash2 className="size-3.5" />
                                                    </Button>
                                                </div>
                                            }
                                            className={
                                                is_current
                                                    ? "border border-emerald-500/40 bg-emerald-500/5 hover:bg-emerald-500/10! dark:bg-emerald-500/10"
                                                    : "border border-ui-border"
                                            }
                                        />
                                    )
                                })
                            )}
                        </div>
                    </div>

                    {/* Footer Action */}
                    <Text
                        as="div"
                        variant="footnote"
                        tone="secondary"
                        mono
                        className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-2 shrink-0"
                    >
                        Detached sessions keep running in background.
                    </Text>

                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 my-2 shrink-0 select-none">
                        <div />
                        <div className="inline-flex items-center select-none rounded-full border border-ui-border p-1">
                            <Button
                                className="px-4 h-8"
                                onClick={() => {
                                    void pty_controller.new_session()
                                    handle_close_sessions_modal()
                                }}
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Plus className="size-3.5" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        New
                                    </Text>
                                </span>
                            </Button>
                        </div>
                        <div className="justify-self-end inline-flex items-center select-none rounded-full border border-ui-border p-1">
                            <Button className="w-14 h-8" onClick={handle_close_sessions_modal}>
                                <ArrowLeft key="back" />
                            </Button>
                        </div>
                    </div>
                </div>
            </FullscreenSheet>

            {/* Workspace Folder Explorer Fullscreen Modal */}
            <FullscreenSheet
                open={is_workspace_modal_open}
                on_close={handle_close_workspace_modal}
                duration={250}
                className="pt-[max(env(safe-area-inset-top),10px)] pb-[max(env(safe-area-inset-bottom),10px)] pl-[max(env(safe-area-inset-left),10px)] pr-[max(env(safe-area-inset-right),10px)]"
            >
                <div className="flex flex-col w-full h-full">
                    {/* Header */}
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-2 pb-3 flex items-center justify-between border-b border-ui-border shrink-0">
                        <div className="flex items-center gap-2">
                            <Folder className="size-5 text-foreground shrink-0" />
                            <Text variant="headline" mono>
                                Workspace Explorer
                            </Text>
                            <Badge tone="subtle" shape="pill" mono className="border border-ui-border px-2 text-[11px]">
                                {pty_state.dir_entries.length} Items
                            </Badge>
                        </div>
                        <div className="flex items-center gap-2">
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                onClick={() => void pty_controller.load_directory()}
                                disabled={pty_state.is_loading_dir}
                                title="Refresh directory"
                                className="rounded-lg"
                            >
                                <RefreshCw className={`size-4 ${pty_state.is_loading_dir ? "animate-spin" : ""}`} />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                onClick={handle_close_workspace_modal}
                                className="rounded-lg"
                                title="Close"
                            >
                                <X className="size-5" />
                            </Button>
                        </div>
                    </div>

                    {/* Current Path Bar */}
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-3 pb-2 shrink-0">
                        <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-ui-border bg-ui-fill-subtle font-mono text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                                <Button
                                    variant="outline"
                                    size="xs"
                                    shape="none"
                                    onClick={() => void pty_controller.navigate_parent_directory()}
                                    disabled={
                                        pty_state.is_loading_dir || !pty_state.dir_path || pty_state.dir_path === "/"
                                    }
                                    title="Parent directory (..)"
                                    className="shrink-0 rounded-lg text-[11px] font-mono"
                                >
                                    <span className="inline-flex items-center gap-1">
                                        <FolderUp className="size-3.5" />
                                        <span>..</span>
                                    </span>
                                </Button>
                                <Text
                                    variant="caption"
                                    weight="medium"
                                    mono
                                    truncate
                                    className="select-text"
                                    title={pty_state.dir_path ?? pty_state.cwd ?? "/"}
                                >
                                    {pty_state.dir_path ?? pty_state.cwd ?? "/"}
                                </Text>
                            </div>

                            {pty_state.status === "connected" &&
                                pty_state.dir_path &&
                                pty_state.dir_path !== pty_state.cwd && (
                                    <Button
                                        variant="primary"
                                        size="xs"
                                        shape="none"
                                        onClick={() => {
                                            if (pty_state.dir_path) {
                                                pty_controller.cd_to_directory(pty_state.dir_path)
                                                handle_close_workspace_modal()
                                            }
                                        }}
                                        className="shrink-0 rounded-lg font-mono"
                                    >
                                        cd Here
                                    </Button>
                                )}
                        </div>
                    </div>

                    {/* Directory Entries List */}
                    <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-none no-scrollbar">
                        <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-2 space-y-1.5 font-mono text-xs">
                            {pty_state.dir_error ? (
                                <EmptyState
                                    title={pty_state.dir_error}
                                    className="rounded-xl border border-ui-border font-mono"
                                />
                            ) : pty_state.is_loading_dir && pty_state.dir_entries.length === 0 ? (
                                <EmptyState title="Loading directory contents..." glow className="font-mono" />
                            ) : pty_state.dir_entries.length === 0 ? (
                                <EmptyState
                                    title="Directory is empty."
                                    className="rounded-xl border border-dashed border-ui-border font-mono"
                                />
                            ) : (
                                pty_state.dir_entries.map((entry) => (
                                    <ListRow
                                        key={entry.path}
                                        size="sm"
                                        variant={entry.is_directory ? "filled" : "plain"}
                                        on_click={
                                            entry.is_directory
                                                ? () => void pty_controller.load_directory(entry.path)
                                                : undefined
                                        }
                                        leading={
                                            entry.is_directory ? (
                                                <Folder className="size-4 text-foreground" />
                                            ) : (
                                                <File className="size-4 text-ui-label-secondary" />
                                            )
                                        }
                                        title={
                                            <Text
                                                variant="caption"
                                                weight={entry.is_directory ? "semibold" : "normal"}
                                                tone="inherit"
                                                mono
                                                className={entry.is_directory ? undefined : "text-foreground/90"}
                                            >
                                                {entry.name}
                                                {entry.is_directory ? "/" : ""}
                                            </Text>
                                        }
                                        subtitle={
                                            <Text
                                                variant="footnote"
                                                tone="inherit"
                                                mono
                                                className="inline-flex items-center gap-2 text-[10px]"
                                            >
                                                <span>{entry.permissions}</span>
                                                <span>•</span>
                                                <span>{entry.mtime_label}</span>
                                                {!entry.is_directory && (
                                                    <>
                                                        <span>•</span>
                                                        <span>{format_entry_size(entry.size)}</span>
                                                    </>
                                                )}
                                            </Text>
                                        }
                                        trailing={
                                            entry.is_directory && pty_state.status === "connected" ? (
                                                <Button
                                                    variant="outline"
                                                    size="xs"
                                                    shape="none"
                                                    onClick={() => {
                                                        pty_controller.cd_to_directory(entry.path)
                                                        handle_close_workspace_modal()
                                                    }}
                                                    title={`cd into ${entry.name}`}
                                                    className="shrink-0 rounded-lg font-mono hover:bg-foreground! hover:text-background"
                                                >
                                                    cd
                                                </Button>
                                            ) : undefined
                                        }
                                        className="border border-ui-border bg-ui-fill-subtle"
                                    />
                                ))
                            )}
                        </div>
                    </div>

                    {/* Footer */}
                    <Text
                        as="div"
                        variant="footnote"
                        tone="secondary"
                        mono
                        truncate
                        className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-2 shrink-0"
                    >
                        Terminal CWD: {pty_state.cwd ?? "Not connected"}
                    </Text>

                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 my-2 shrink-0 select-none">
                        <div />
                        {pty_state.cwd && pty_state.dir_path && pty_state.dir_path !== pty_state.cwd ? (
                            <div className="inline-flex items-center select-none rounded-full border border-ui-border p-1">
                                <Button
                                    className="px-4 h-8 font-mono text-xs font-medium"
                                    onClick={() => void pty_controller.load_directory(pty_state.cwd ?? undefined)}
                                >
                                    Reset to Terminal CWD
                                </Button>
                            </div>
                        ) : (
                            <div />
                        )}
                        <div className="justify-self-end inline-flex items-center select-none rounded-full border border-ui-border p-1">
                            <Button className="w-14 h-8" onClick={handle_close_workspace_modal}>
                                <ArrowLeft key="back" />
                            </Button>
                        </div>
                    </div>
                </div>
            </FullscreenSheet>
        </div>
    )
}

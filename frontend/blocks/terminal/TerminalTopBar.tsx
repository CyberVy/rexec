"use client"

import { ChevronDown, Loader2, Play, Trash2, Keyboard, Folder, Copy, Check, MoreHorizontal, Power } from "lucide-react"
import { useState } from "react"
import { useController } from "@/components/hooks"
import { Button, Menu, Popover, Text } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"
import { session_controller } from "@/core/controllers/session_controller"

function format_display_path(cwd: string | null): string {
    if (!cwd) return "Workspace"
    const segments = cwd.split("/").filter(Boolean)
    if (segments.length <= 2) return cwd
    return `.../${segments.slice(-2).join("/")}`
}

export interface TerminalTopBarProps {
    is_accessory_bar_open: boolean
    on_toggle_accessory_bar: () => void
    on_open_sessions: () => void
    on_open_workspace: () => void
}

export function TerminalTopBar({
    is_accessory_bar_open,
    on_toggle_accessory_bar,
    on_open_sessions,
    on_open_workspace
}: TerminalTopBarProps) {
    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const session_state = useController(session_controller, {
        events: ["change", "status_change"]
    })

    const [is_actions_menu_open, set_is_actions_menu_open] = useState(false)
    const [is_buffer_copied, set_is_buffer_copied] = useState(false)

    const handle_connect = () => {
        void pty_controller.connect()
    }

    const handle_disconnect = () => {
        pty_controller.disconnect()
    }

    const handle_clear = () => {
        pty_controller.clear()
    }

    const handle_copy_buffer = async () => {
        const content = pty_controller.get_plain_text()
        if (!content) return
        try {
            await navigator.clipboard.writeText(content)
            set_is_buffer_copied(true)
            setTimeout(() => set_is_buffer_copied(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    return (
        <div className="flex flex-col gap-1 px-1.5 py-1 rounded-lg bg-ui-fill-subtle border border-ui-border text-xs font-mono shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
                {/* Status + Session Picker */}
                <Button
                    variant="outline"
                    shape="none"
                    onClick={on_open_sessions}
                    title={
                        pty_state.session_id
                            ? `Status: ${pty_state.status} • Session: ${pty_state.session_id}`
                            : pty_state.is_listing && pty_state.sessions.length === 0
                              ? `Status: ${pty_state.status} • Checking sessions...`
                              : `Status: ${pty_state.status} • ${pty_state.sessions.length} sessions`
                    }
                    className="h-7 px-2 rounded-md text-[11px] shrink-0 text-ui-label-secondary hover:text-ui-label-strong"
                >
                    <span className="inline-flex items-center gap-1.5">
                        <span
                            className={`size-2 rounded-full shrink-0 ${
                                pty_state.status === "connected"
                                    ? "bg-ui-success animate-pulse"
                                    : pty_state.status === "connecting"
                                      ? "bg-ui-warning animate-pulse"
                                      : "bg-foreground/40"
                            }`}
                        />
                        <Text variant="footnote" tone="inherit" mono truncate>
                            {pty_state.status === "connecting"
                                ? "Connecting"
                                : pty_state.session_id
                                  ? pty_state.session_id.slice(0, 6)
                                  : pty_state.is_listing && pty_state.sessions.length === 0
                                    ? "Sessions (...)"
                                    : `Sessions (${pty_state.sessions.length})`}
                        </Text>
                        {pty_state.is_listing && !pty_state.session_id && pty_state.status !== "connecting" ? (
                            <Loader2 className="size-3 shrink-0 animate-spin text-ui-label-tertiary" />
                        ) : (
                            <ChevronDown className="size-3 shrink-0 text-ui-label-tertiary" />
                        )}
                    </span>
                </Button>

                {/* Workspace Picker */}
                <Button
                    variant="ghost"
                    shape="none"
                    onClick={on_open_workspace}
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
                            className="h-7 px-2 rounded-md bg-decorative-emerald-600 hover:bg-decorative-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-[11px]"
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
                        onClick={on_toggle_accessory_bar}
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
                        panel_class_name="w-44"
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
                        <Text variant="footnote" tone="inherit" mono className="text-ui-warning shrink-0">
                            Exited with code {pty_state.exit_code}
                        </Text>
                    )}
                    {pty_state.error && (
                        <Text variant="footnote" tone="inherit" mono truncate className="text-ui-destructive">
                            {pty_state.error}
                        </Text>
                    )}
                </div>
            )}
        </div>
    )
}

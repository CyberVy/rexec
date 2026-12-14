"use client"

import { Loader2, Play } from "lucide-react"
import { useState, useCallback } from "react"
import { useController } from "@/components/hooks"
import { Button, ListRow, SectionHeader, Text, view_switcher_controller } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"
import { session_controller } from "@/core/controllers/session_controller"
import { TerminalShortcutBar } from "../shortcuts"
import {
    TerminalAccessoryBar,
    TerminalCommandBar,
    TerminalSessionsModal,
    TerminalSurface,
    TerminalTopBar,
    TerminalWorkspaceModal
} from "../terminal"

export function TerminalView() {
    const [is_sessions_modal_open, set_is_sessions_modal_open] = useState(false)
    const [is_workspace_modal_open, set_is_workspace_modal_open] = useState(false)
    const [is_accessory_bar_open, set_is_accessory_bar_open] = useState(true)

    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const session_state = useController(session_controller, {
        events: ["change", "status_change"]
    })

    const is_connected = pty_state.status === "connected"
    const detached_sessions = pty_state.sessions.filter((s) => s.status === "detached")
    const is_checking_sessions = session_state.agent_online && pty_state.is_listing && detached_sessions.length === 0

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

    const handle_toggle_accessory_bar = useCallback(() => {
        set_is_accessory_bar_open((prev) => !prev)
    }, [])

    const handle_connect = () => {
        void pty_controller.connect()
    }

    return (
        <div className="flex flex-col h-[calc(100vh-var(--ui-safe-top))] px-4 pt-[calc(1rem+var(--ui-top-clearance))] pb-24 gap-2 min-h-0">
            <TerminalTopBar
                is_accessory_bar_open={is_accessory_bar_open}
                on_toggle_accessory_bar={handle_toggle_accessory_bar}
                on_open_sessions={handle_open_sessions_modal}
                on_open_workspace={handle_open_workspace_modal}
            />

            {/* Unified Styled DOM Terminal Container */}
            <div className="flex-1 min-h-0 relative rounded-xl overflow-hidden border border-ui-border bg-background shadow-inner">
                <TerminalSurface padding_className="px-3 py-2.5" />

                {pty_state.status === "disconnected" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-ui-surface-sheet backdrop-blur-xs gap-3.5 z-10 p-4">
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
                                            leading={<span className="size-2 rounded-full bg-ui-warning" />}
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
                                                    className="px-2.5 py-1 rounded bg-decorative-emerald-600 hover:bg-decorative-emerald-500 text-ui-label-overlay font-medium text-xs shrink-0"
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
                        ) : is_checking_sessions ? (
                            <div className="flex flex-col items-center gap-2.5">
                                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-ui-border bg-ui-fill-subtle text-ui-label-secondary font-mono">
                                    <Loader2 className="size-3.5 animate-spin shrink-0" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        Checking Remote Sessions...
                                    </Text>
                                </div>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    shape="none"
                                    onClick={handle_connect}
                                    className="rounded-lg font-mono"
                                >
                                    New Shell Session
                                </Button>
                            </div>
                        ) : (
                            <Button
                                variant="unstyled"
                                onClick={handle_connect}
                                disabled={!session_state.agent_online}
                                className="px-4 py-2 rounded-lg bg-decorative-emerald-600 hover:bg-decorative-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-xs font-mono shadow-lg"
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

            <TerminalShortcutBar disabled={!is_connected} />
            <TerminalCommandBar />
            {is_accessory_bar_open && <TerminalAccessoryBar />}

            <TerminalSessionsModal open={is_sessions_modal_open} on_close={handle_close_sessions_modal} />
            <TerminalWorkspaceModal open={is_workspace_modal_open} on_close={handle_close_workspace_modal} />
        </div>
    )
}

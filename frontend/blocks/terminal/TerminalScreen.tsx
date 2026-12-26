"use client"

import { Loader2, Play, Plus, Server } from "lucide-react"
import { useState, useCallback } from "react"
import { useController } from "@/components/hooks"
import { Button, button_effects, List, ListRow, SectionHeader, Text, screen_switcher_controller } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"
import { session_controller } from "@/core/controllers/session_controller"
import { TerminalAccessoryBar } from "./TerminalAccessoryBar"
import { TerminalCommandBar } from "./TerminalCommandBar"
import { TerminalSessionsSheet } from "./TerminalSessionsSheet"
import { TerminalShortcutBar } from "./TerminalShortcutBar"
import { TerminalSurface } from "./TerminalSurface"
import { TerminalTopBar } from "./TerminalTopBar"
import { TerminalWorkspaceSheet } from "./TerminalWorkspaceSheet"

export function TerminalScreen() {
    const [is_sessions_sheet_open, set_is_sessions_sheet_open] = useState(false)
    const [is_workspace_sheet_open, set_is_workspace_sheet_open] = useState(false)
    const [is_accessory_bar_open, set_is_accessory_bar_open] = useState(true)

    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const session_state = useController(session_controller, {
        events: ["change", "status_change"]
    })

    const is_connected = pty_state.status === "connected"
    const active_agent = session_state.active_agent_id ? session_state.agents[session_state.active_agent_id] : null
    const detached_sessions = pty_state.sessions.filter((s) => s.status === "detached")
    const is_checking_sessions = session_state.agent_online && pty_state.is_listing && detached_sessions.length === 0
    const show_node_context =
        active_agent !== null && (detached_sessions.length > 0 || is_checking_sessions || session_state.agent_online)

    const handle_open_sessions_sheet = useCallback(() => {
        void pty_controller.refresh_sessions()
        screen_switcher_controller.hide_toolbar()
        set_is_sessions_sheet_open(true)
    }, [])

    const handle_close_sessions_sheet = useCallback(() => {
        screen_switcher_controller.show_toolbar()
        set_is_sessions_sheet_open(false)
    }, [])

    const handle_open_workspace_sheet = useCallback(() => {
        void pty_controller.load_directory(pty_controller.state.cwd ?? undefined)
        screen_switcher_controller.hide_toolbar()
        set_is_workspace_sheet_open(true)
    }, [])

    const handle_close_workspace_sheet = useCallback(() => {
        screen_switcher_controller.show_toolbar()
        set_is_workspace_sheet_open(false)
    }, [])

    const handle_toggle_accessory_bar = useCallback(() => {
        set_is_accessory_bar_open((prev) => !prev)
    }, [])

    const handle_connect = () => {
        void pty_controller.connect()
    }

    const handle_open_nodes = () => {
        screen_switcher_controller.switch_screen("nodes")
    }

    return (
        <div
            className={`relative flex flex-col h-[calc(100vh-var(--ui-safe-top))] px-4 pt-3 gap-2 min-h-0 ${
                is_accessory_bar_open
                    ? "pb-[calc(8.5rem+var(--ui-safe-bottom))]"
                    : "pb-[calc(6.25rem+var(--ui-safe-bottom))]"
            }`}
        >
            <TerminalTopBar
                is_accessory_bar_open={is_accessory_bar_open}
                on_toggle_accessory_bar={handle_toggle_accessory_bar}
                on_open_sessions={handle_open_sessions_sheet}
                on_open_workspace={handle_open_workspace_sheet}
            />

            {/* Unified Styled DOM Terminal Container */}
            <div className="flex-1 min-h-0 relative rounded-xl overflow-hidden bg-background shadow-inner">
                <TerminalSurface padding_className="px-3 py-1.5" />

                {pty_state.status === "disconnected" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-ui-surface-sheet backdrop-blur-xs gap-3.5 z-10 p-4">
                        {detached_sessions.length > 0 ? (
                            <div className="flex flex-col items-center gap-2.5 max-w-sm w-full">
                                <SectionHeader
                                    title="Detached Sessions"
                                    count={detached_sessions.length}
                                    className="w-full font-mono"
                                />
                                <List inset={false} className="w-full">
                                    {detached_sessions.slice(0, 3).map((s) => (
                                        <ListRow
                                            key={s.session_id}
                                            size="sm"
                                            variant="plain"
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
                                                    className="px-2.5 py-1 rounded-md bg-decorative-emerald-600 hover:bg-decorative-emerald-500 text-ui-label-overlay font-medium text-xs shrink-0"
                                                >
                                                    Resume
                                                </Button>
                                            }
                                        />
                                    ))}
                                </List>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    click_effect={button_effects.bounce(1, 1.15)}
                                    onClick={handle_connect}
                                    disabled={!session_state.agent_online}
                                    className="mt-1 rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover text-ui-label-strong font-mono"
                                >
                                    <span className="inline-flex items-center gap-1.5">
                                        <Plus className="size-3.5 shrink-0" />
                                        <Text variant="caption" weight="medium" tone="inherit" mono>
                                            New Session
                                        </Text>
                                    </span>
                                </Button>
                            </div>
                        ) : is_checking_sessions ? (
                            <div className="flex flex-col items-center gap-2.5">
                                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-ui-fill-subtle text-ui-label-secondary font-mono">
                                    <Loader2 className="size-3.5 animate-spin shrink-0" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        Checking Remote Sessions...
                                    </Text>
                                </div>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    click_effect={button_effects.bounce(1, 1.15)}
                                    onClick={handle_connect}
                                    className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover text-ui-label-strong font-mono"
                                >
                                    <span className="inline-flex items-center gap-1.5">
                                        <Plus className="size-3.5 shrink-0" />
                                        <Text variant="caption" weight="medium" tone="inherit" mono>
                                            New Session
                                        </Text>
                                    </span>
                                </Button>
                            </div>
                        ) : session_state.agent_online ? (
                            <Button
                                variant="unstyled"
                                motion="rubber"
                                click_effect={button_effects.bounce(1, 1.15)}
                                onClick={handle_connect}
                                className="px-4 py-2 rounded-lg bg-decorative-emerald-600 hover:bg-decorative-emerald-500 text-ui-label-overlay font-medium text-xs font-mono shadow-lg"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Play className="size-3.5 shrink-0" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        Open Terminal
                                    </Text>
                                </span>
                            </Button>
                        ) : (
                            <div className="flex flex-col items-center gap-2.5">
                                <Text variant="caption" tone="secondary" mono>
                                    {session_state.agent_ids.length === 0
                                        ? "No Node Agents Configured"
                                        : "Waiting for Agent to Connect..."}
                                </Text>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    onClick={handle_open_nodes}
                                    className="rounded-lg font-mono"
                                >
                                    <span className="inline-flex items-center gap-1.5">
                                        <Server className="size-3.5 shrink-0" />
                                        <Text variant="caption" weight="medium" tone="inherit" mono>
                                            {session_state.agent_ids.length === 0 ? "Add Node" : "Manage Nodes"}
                                        </Text>
                                    </span>
                                </Button>
                            </div>
                        )}

                        {show_node_context && (
                            <Button
                                variant="ghost"
                                size="xs"
                                shape="pill"
                                motion="glass"
                                onClick={handle_open_nodes}
                                title="Switch node"
                                className="text-ui-label-tertiary hover:text-ui-label-strong font-mono"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Server className="size-3 shrink-0" />
                                    <Text variant="footnote" tone="inherit" mono truncate className="max-w-48">
                                        {active_agent.name}
                                    </Text>
                                </span>
                            </Button>
                        )}
                    </div>
                )}
            </div>

            <div className="absolute inset-x-4 bottom-[max(var(--ui-safe-bottom),16px)] z-20 flex flex-col rounded-2xl bg-ui-surface-fullscreen border border-ui-separator shadow-ui-drop-md divide-y divide-ui-separator overflow-hidden">
                <TerminalShortcutBar disabled={!is_connected} embedded />
                {is_accessory_bar_open && <TerminalAccessoryBar embedded />}
                <TerminalCommandBar />
            </div>

            <TerminalSessionsSheet open={is_sessions_sheet_open} on_close={handle_close_sessions_sheet} />
            <TerminalWorkspaceSheet open={is_workspace_sheet_open} on_close={handle_close_workspace_sheet} />
        </div>
    )
}

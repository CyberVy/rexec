"use client"

import { X, ArrowLeft, Plus, Trash2, RefreshCw, MapPin } from "lucide-react"
import { useController } from "@/components/hooks"
import { Badge, Button, button_effects, EmptyState, FullscreenSheet, List, ListRow, Text } from "@/components"
import { format_bytes, format_pty_ttl } from "@/core/format"
import { pty_controller } from "@/core/controllers/pty_controller"
import { session_controller } from "@/core/controllers/session_controller"

export interface TerminalSessionsSheetProps {
    open: boolean
    on_close: () => void
}

export function TerminalSessionsSheet({ open, on_close }: TerminalSessionsSheetProps) {
    const pty_state = useController(pty_controller, {
        events: ["change"]
    })
    const session_state = useController(session_controller, {
        events: ["change"]
    })
    const selected_agent = pty_state.node_id ? session_state.agents[pty_state.node_id] : null

    return (
        <FullscreenSheet open={open} on_close={on_close} duration={250} safe_inset>
            <div className="flex flex-col w-full h-full">
                <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between border-b border-ui-separator shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <Text variant="headline" mono truncate>
                            Terminal Sessions
                        </Text>
                        {selected_agent && (
                            <Badge tone="subtle" shape="pill" mono className="px-2 text-[11px] max-w-28 truncate">
                                {selected_agent.name}
                            </Badge>
                        )}
                        <Badge tone="subtle" shape="pill" mono className="px-2 text-[11px] shrink-0">
                            {pty_state.is_listing && pty_state.sessions.length === 0
                                ? "Checking..."
                                : `${pty_state.sessions.length}`}
                        </Badge>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <Button
                            variant="ghost"
                            size="icon"
                            shape="none"
                            motion="rubber"
                            click_effect={button_effects.spin(360)}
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
                            motion="rubber"
                            onClick={on_close}
                            className="rounded-lg"
                            title="Close"
                        >
                            <X className="size-5" />
                        </Button>
                    </div>
                </div>

                {/* List */}
                <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 font-mono text-xs">
                        {pty_state.is_listing && pty_state.sessions.length === 0 ? (
                            <EmptyState title="Checking remote sessions..." glow className="font-mono" />
                        ) : pty_state.sessions.length === 0 ? (
                            <EmptyState title="No active or detached sessions on remote agent." className="font-mono" />
                        ) : (
                            <List inset={false}>
                                {pty_state.sessions.map((s) => {
                                    const is_current =
                                        s.session_id === pty_state.session_id && pty_state.status === "connected"
                                    return (
                                        <ListRow
                                            key={s.session_id}
                                            size="md"
                                            variant="plain"
                                            leading={
                                                <span
                                                    className={`size-2 rounded-full ${
                                                        s.status === "attached" ? "bg-ui-success" : "bg-ui-warning"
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
                                                            className="bg-ui-success-subtle text-ui-success"
                                                        >
                                                            Active
                                                        </Badge>
                                                    )}
                                                    {s.persistent && <Badge tone="subtle">Persistent</Badge>}
                                                </span>
                                            }
                                            subtitle={
                                                <div className="flex flex-col gap-0.5 min-w-0">
                                                    <Text
                                                        variant="footnote"
                                                        tone="inherit"
                                                        mono
                                                        className="inline-flex flex-wrap items-center gap-1.5"
                                                    >
                                                        <span className="capitalize">{s.status}</span>
                                                        {(s.persistent || s.status === "detached") && (
                                                            <>
                                                                <span>·</span>
                                                                <span>{format_pty_ttl(s)}</span>
                                                            </>
                                                        )}
                                                        {s.buffered_bytes > 0 && (
                                                            <>
                                                                <span>·</span>
                                                                <span>{format_bytes(s.buffered_bytes)}</span>
                                                            </>
                                                        )}
                                                    </Text>
                                                    {s.cwd && (
                                                        <Text variant="footnote" tone="tertiary" mono truncate>
                                                            {s.cwd}
                                                        </Text>
                                                    )}
                                                </div>
                                            }
                                            trailing={
                                                <div className="flex items-center gap-1.5">
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        shape="none"
                                                        motion="rubber"
                                                        click_effect={button_effects.bounce(1, 1.15)}
                                                        onClick={() =>
                                                            void pty_controller.set_session_persistent(
                                                                s.session_id,
                                                                !s.persistent
                                                            )
                                                        }
                                                        title={
                                                            s.persistent
                                                                ? "Disable persistence (restore orphan TTL)"
                                                                : "Enable persistence (keep alive indefinitely)"
                                                        }
                                                        className={`size-7 rounded-lg font-mono ${
                                                            s.persistent
                                                                ? "bg-ui-fill-active text-ui-label-strong font-medium"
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
                                                                on_close()
                                                            }}
                                                            className="rounded-lg font-mono"
                                                        >
                                                            Attach
                                                        </Button>
                                                    )}
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        shape="none"
                                                        onClick={() => void pty_controller.kill_session(s.session_id)}
                                                        title="Kill session process"
                                                        className="size-7 rounded-lg text-ui-label-tertiary hover:bg-ui-destructive-subtle hover:text-ui-destructive"
                                                    >
                                                        <Trash2 className="size-3.5" />
                                                    </Button>
                                                </div>
                                            }
                                            className={
                                                is_current ? "bg-ui-success/6 hover:bg-ui-success/10!" : undefined
                                            }
                                        />
                                    )
                                })}
                            </List>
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

                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 my-2 shrink-0">
                    <div />
                    <Button
                        variant="outline"
                        shape="pill"
                        motion="glass"
                        click_effect={button_effects.bounce(1, 1.15)}
                        className="px-5 h-10"
                        disabled={selected_agent?.status !== "online"}
                        onClick={() => {
                            void pty_controller.new_session()
                            on_close()
                        }}
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <Plus className="size-3.5" />
                            <Text variant="caption" weight="medium" tone="inherit" mono>
                                New
                            </Text>
                        </span>
                    </Button>
                    <Button
                        variant="outline"
                        shape="pill"
                        motion="glass"
                        click_effect={button_effects.nudge(-4, 0)}
                        className="justify-self-end w-16 h-10"
                        onClick={on_close}
                        title="Back"
                    >
                        <ArrowLeft className="size-4.5" />
                    </Button>
                </div>
            </div>
        </FullscreenSheet>
    )
}

"use client"

import {
    X,
    ArrowLeft,
    Plus,
    RefreshCw,
    Trash2,
    Pencil,
    Power,
    Activity,
    Globe,
    KeyRound,
    Eye,
    EyeOff,
    Check,
    Tag,
    Wifi
} from "lucide-react"
import { useState, useCallback } from "react"
import { useController } from "@/components/hooks"
import {
    Badge,
    Button,
    button_effects,
    EmptyState,
    FullscreenSheet,
    Text,
    TextField,
    screen_switcher_controller
} from "@/components"
import { session_controller } from "@/core/controllers/session_controller"
import { ViewTopBar } from "../shared"

export function NodesScreen() {
    const session = useController(session_controller, {
        events: ["change", "status_change"]
    })

    const [is_sheet_open, set_is_sheet_open] = useState(false)
    const [editing_agent_id, set_editing_agent_id] = useState<string | null>(null)
    const [form_name, set_form_name] = useState("")
    const [form_hub, set_form_hub] = useState("")
    const [form_token, set_form_token] = useState("")
    const [show_tokens, set_show_tokens] = useState<Record<string, boolean>>({})

    const handle_open_add_sheet = useCallback(() => {
        screen_switcher_controller.hide_toolbar()
        set_editing_agent_id(null)
        set_form_name("")
        set_form_hub("")
        set_form_token("")
        set_is_sheet_open(true)
    }, [])

    const handle_open_edit_sheet = (agent_id: string) => {
        const agent = session.agents[agent_id]
        if (!agent) return
        screen_switcher_controller.hide_toolbar()
        set_editing_agent_id(agent_id)
        set_form_name(agent.name)
        set_form_hub(agent.hub_url)
        set_form_token(agent.token)
        set_is_sheet_open(true)
    }

    const handle_close_sheet = useCallback(() => {
        screen_switcher_controller.show_toolbar()
        set_is_sheet_open(false)
    }, [])

    const online_count = Object.values(session.agents).filter((a) => a.is_online).length
    const total_count = session.agent_ids.length

    const handle_submit = (e: React.FormEvent) => {
        e.preventDefault()
        if (!form_hub.trim()) return

        if (editing_agent_id) {
            session_controller.update_agent(editing_agent_id, {
                name: form_name.trim() || session.agents[editing_agent_id]?.name,
                hub_url: form_hub,
                token: form_token
            })
        } else {
            session_controller.add_agent({
                name: form_name.trim() || undefined,
                hub_url: form_hub,
                token: form_token
            })
        }
        handle_close_sheet()
    }

    const toggle_show_token = (id: string) => {
        set_show_tokens((prev) => ({ ...prev, [id]: !prev[id] }))
    }

    return (
        <div className="flex flex-col px-4 pt-3 pb-24 gap-2 min-h-0">
            <ViewTopBar active_screen="nodes">
                <div className="flex-1 min-w-0 flex items-center gap-2 px-1">
                    <Badge tone="subtle" shape="pill" mono className="bg-background/60 px-2 gap-1 text-[11px] shrink-0">
                        <Wifi className="size-3" />
                        {online_count}/{total_count}
                    </Badge>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    <Button
                        variant="ghost"
                        shape="none"
                        motion="rubber"
                        click_effect={button_effects.spin(360)}
                        onClick={() => session_controller.refresh_all_agents()}
                        disabled={session.is_checking || session.agent_ids.length === 0}
                        title="Refresh all"
                        aria-label="Refresh all"
                        className="size-7 rounded-md text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <RefreshCw className={`size-3.5 ${session.is_checking ? "animate-spin" : ""}`} />
                    </Button>

                    <Button
                        variant="primary"
                        shape="none"
                        motion="rubber"
                        click_effect={button_effects.bounce(1, 1.15)}
                        onClick={handle_open_add_sheet}
                        title="Add node"
                        aria-label="Add node"
                        className="size-7 rounded-md shrink-0"
                    >
                        <Plus className="size-3.5" />
                    </Button>
                </div>
            </ViewTopBar>

            <div className="flex-1 min-h-0">
                {session.agent_ids.length === 0 ? (
                    <EmptyState
                        title="No nodes"
                        className="min-h-48 font-mono"
                        action={
                            <Button
                                variant="primary"
                                size="sm"
                                shape="none"
                                motion="rubber"
                                click_effect={button_effects.bounce(1, 1.15)}
                                onClick={handle_open_add_sheet}
                                title="Add node"
                                aria-label="Add node"
                                className="rounded-lg"
                            >
                                <Plus className="size-3.5" />
                            </Button>
                        }
                    />
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 content-start">
                        {session.agent_ids.map((agent_id) => {
                            const agent = session.agents[agent_id]
                            if (!agent) return null
                            const is_active = agent_id === session.active_agent_id
                            const is_revealed = !!show_tokens[agent_id]
                            const has_partial_channels =
                                !!agent.channels &&
                                (agent.channels.pty ||
                                    agent.channels.exec ||
                                    agent.channels.file ||
                                    agent.channels.forward)
                            const status_label = agent.is_online
                                ? "Online"
                                : has_partial_channels
                                  ? "Partial"
                                  : "Offline"

                            return (
                                <div
                                    key={agent_id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => handle_open_edit_sheet(agent_id)}
                                    onKeyDown={(e) => {
                                        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                                            e.preventDefault()
                                            handle_open_edit_sheet(agent_id)
                                        }
                                    }}
                                    className={`p-3.5 rounded-2xl transition flex flex-col gap-2.5 cursor-pointer ${
                                        is_active
                                            ? "bg-ui-fill-subtle ring-1 ring-inset ring-ui-border-hover"
                                            : "bg-ui-fill-subtle hover:bg-ui-fill-hover/60"
                                    }`}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span
                                                className={`size-2 rounded-full shrink-0 ${
                                                    agent.is_online ? "bg-ui-success animate-pulse" : "bg-foreground/20"
                                                }`}
                                            />
                                            <Text variant="body" weight="semibold" truncate>
                                                {agent.name}
                                            </Text>
                                            {is_active && (
                                                <Badge
                                                    tone="custom"
                                                    mono
                                                    title="Active"
                                                    className="bg-foreground/10 text-foreground"
                                                >
                                                    <Check className="size-3" />
                                                </Badge>
                                            )}
                                            {agent.node_id && (
                                                <Badge
                                                    tone="subtle"
                                                    mono
                                                    className="hidden max-w-32 truncate bg-background/60 sm:inline-flex"
                                                >
                                                    {agent.node_id}
                                                </Badge>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-2 shrink-0">
                                            {agent.is_online && agent.latency_ms !== null && (
                                                <Text variant="footnote" tone="secondary" mono>
                                                    {agent.latency_ms}ms
                                                </Text>
                                            )}
                                            <Text variant="caption" tone="secondary" mono>
                                                {status_label}
                                            </Text>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-background/60 p-2.5 rounded-xl">
                                        <div className="min-w-0 flex items-center gap-1.5">
                                            <Globe className="size-3.5 shrink-0 text-ui-label-tertiary" />
                                            <Text variant="caption" mono truncate title={agent.hub_url}>
                                                {agent.hub_url || "-"}
                                            </Text>
                                        </div>

                                        <div className="min-w-0 flex items-center justify-between gap-1">
                                            <div className="min-w-0 flex items-center gap-1.5">
                                                <KeyRound className="size-3.5 shrink-0 text-ui-label-tertiary" />
                                                <Text variant="caption" mono truncate>
                                                    {is_revealed
                                                        ? agent.token
                                                        : agent.token
                                                          ? `${agent.token.slice(0, 4)}••••••••`
                                                          : "-"}
                                                </Text>
                                            </div>
                                            {agent.token && (
                                                <Button
                                                    variant="unstyled"
                                                    motion="rubber"
                                                    onClick={(e) => {
                                                        e.stopPropagation()
                                                        toggle_show_token(agent_id)
                                                    }}
                                                    title={is_revealed ? "Hide token" : "Show token"}
                                                    aria-label={is_revealed ? "Hide token" : "Show token"}
                                                    className="size-6 text-ui-label-secondary hover:text-ui-label-strong shrink-0"
                                                >
                                                    {is_revealed ? (
                                                        <EyeOff className="size-3.5" />
                                                    ) : (
                                                        <Eye className="size-3.5" />
                                                    )}
                                                </Button>
                                            )}
                                        </div>
                                    </div>

                                    {agent.channels && (
                                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                            {(["pty", "exec", "file", "forward"] as const).map((channel) => {
                                                const active = agent.channels![channel]
                                                return (
                                                    <Badge
                                                        key={channel}
                                                        tone="custom"
                                                        mono
                                                        className={
                                                            active
                                                                ? "gap-1 bg-background/60 text-ui-label-strong"
                                                                : "gap-1 bg-ui-fill-faint text-ui-label-tertiary"
                                                        }
                                                    >
                                                        <span
                                                            className={`size-1.5 rounded-full ${active ? "bg-ui-success" : "bg-foreground/25"}`}
                                                        />
                                                        {channel}
                                                    </Badge>
                                                )
                                            })}
                                        </div>
                                    )}

                                    <div
                                        className="flex items-center justify-between gap-2 pt-0.5"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <div className="flex items-center gap-1">
                                            {!is_active && (
                                                <Button
                                                    variant="ghost"
                                                    shape="none"
                                                    motion="rubber"
                                                    click_effect={button_effects.bounce(1, 1.15)}
                                                    onClick={() => session_controller.select_agent(agent_id)}
                                                    title="Activate"
                                                    aria-label="Activate"
                                                    className="size-7 rounded-lg bg-background/80 hover:bg-background text-ui-label-strong"
                                                >
                                                    <Power className="size-3.5" />
                                                </Button>
                                            )}

                                            <Button
                                                variant="ghost"
                                                shape="none"
                                                motion="rubber"
                                                click_effect={button_effects.bounce(1, 1.15)}
                                                onClick={() => {
                                                    if (agent.is_checking) return
                                                    session_controller.refresh_agent_status(agent_id)
                                                }}
                                                title="Check"
                                                aria-label="Check"
                                                className="size-7 rounded-lg"
                                            >
                                                <Activity
                                                    className={`size-3.5 ${agent.is_checking ? "animate-pulse" : ""}`}
                                                />
                                            </Button>

                                            <Button
                                                variant="ghost"
                                                shape="none"
                                                onClick={() => handle_open_edit_sheet(agent_id)}
                                                title="Edit"
                                                aria-label="Edit"
                                                className="size-7 rounded-lg"
                                            >
                                                <Pencil className="size-3.5" />
                                            </Button>
                                        </div>

                                        <Button
                                            variant="ghost"
                                            shape="none"
                                            onClick={() => session_controller.remove_agent(agent_id)}
                                            title="Delete"
                                            aria-label="Delete"
                                            className="size-7 rounded-lg text-ui-label-tertiary hover:text-ui-destructive hover:bg-ui-destructive-subtle"
                                        >
                                            <Trash2 className="size-3.5" />
                                        </Button>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                )}
            </div>

            <FullscreenSheet open={is_sheet_open} on_close={handle_close_sheet} duration={250} safe_inset>
                <div className="flex flex-col w-full h-full">
                    <div className="w-full max-w-xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between border-b border-ui-separator shrink-0">
                        <Text variant="headline" mono>
                            {editing_agent_id ? "Edit Node" : "Add Node"}
                        </Text>
                        <Button
                            variant="ghost"
                            size="icon"
                            shape="none"
                            motion="rubber"
                            onClick={handle_close_sheet}
                            className="rounded-lg"
                            title="Close"
                            aria-label="Close"
                        >
                            <X className="size-5" />
                        </Button>
                    </div>

                    <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                        <form
                            onSubmit={handle_submit}
                            className="w-full max-w-xl mx-auto px-2 sm:px-4 py-4 flex flex-col gap-4"
                        >
                            <TextField
                                value={form_name}
                                on_change={set_form_name}
                                placeholder="Name"
                                icon={<Tag className="size-4" />}
                                bordered={false}
                                input_text_class_name="text-sm font-mono text-foreground"
                                className="bg-ui-fill-subtle"
                            />

                            <TextField
                                value={form_hub}
                                on_change={set_form_hub}
                                placeholder="Hub URL"
                                icon={<Globe className="size-4" />}
                                bordered={false}
                                input_text_class_name="text-sm font-mono text-foreground"
                                className="bg-ui-fill-subtle"
                            />

                            <TextField
                                value={form_token}
                                on_change={set_form_token}
                                placeholder="Token"
                                icon={<KeyRound className="size-4" />}
                                bordered={false}
                                input_text_class_name="text-sm font-mono text-foreground"
                                className="bg-ui-fill-subtle"
                            />

                            <div className="flex items-center justify-end gap-3 pt-2">
                                <Button variant="ghost" size="md" onClick={handle_close_sheet} className="font-mono">
                                    <X className="size-4" />
                                    Cancel
                                </Button>
                                <Button type="submit" variant="primary" size="md" className="px-5 font-mono">
                                    <Check className="size-4" />
                                    Save
                                </Button>
                            </div>
                        </form>
                    </div>

                    <div className="flex justify-end px-2 my-2 shrink-0">
                        <Button
                            variant="outline"
                            shape="pill"
                            motion="glass"
                            click_effect={button_effects.nudge(-4, 0)}
                            className="w-16 h-10"
                            onClick={handle_close_sheet}
                            title="Back"
                            aria-label="Back"
                        >
                            <ArrowLeft className="size-4.5" />
                        </Button>
                    </div>
                </div>
            </FullscreenSheet>
        </div>
    )
}

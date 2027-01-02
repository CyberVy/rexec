"use client"

import {
    X,
    ArrowLeft,
    Plus,
    RefreshCw,
    Trash2,
    Pencil,
    Activity,
    Globe,
    KeyRound,
    Eye,
    EyeOff,
    Check,
    Tag,
    Wifi,
    Terminal,
    Zap,
    Cpu,
    Copy,
    ArrowUpDown,
    Layers
} from "lucide-react"
import { useState, useCallback } from "react"
import { useController } from "@/components/hooks"
import {
    Alert,
    Badge,
    Button,
    button_effects,
    EmptyState,
    FullscreenSheet,
    Gauge,
    Text,
    TextField,
    screen_switcher_controller
} from "@/components"
import { get_usage_tone, usage_percent } from "@/core/format"
import { format_node_env_export } from "@/core/node_config"
import { exec_controller } from "@/core/controllers/exec_controller"
import { pty_controller } from "@/core/controllers/pty_controller"
import {
    count_agent_running_tasks,
    get_sorted_agents,
    get_total_running_tasks,
    session_controller,
    type AgentRecord
} from "@/core/controllers/session_controller"
import { ViewTopBar } from "../shared"
import { NodeConfigSheet } from "./NodeConfigSheet"
import { NodeResourcesSheet } from "./NodeResourcesSheet"

function get_mini_meter_text_class(percent: number): string {
    const tone = get_usage_tone(percent)
    if (tone === "destructive") return "text-ui-destructive"
    if (tone === "warning") return "text-ui-warning"
    return "text-ui-label-strong"
}

function MiniMetricRing({ label, percent }: { label: string; percent: number }) {
    const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0))
    const rounded = Math.round(clamped)
    const tone_class = get_mini_meter_text_class(clamped)
    return (
        <div className="inline-flex items-center gap-1 shrink-0" title={`${label} ${rounded}%`}>
            <Gauge value={clamped} max={100} size={18} aria_label={`${label} ${rounded}%`} className={tone_class} />
            <Text variant="footnote" tone="secondary" mono className="text-[10px] leading-none">
                {label}
            </Text>
            <Text
                variant="footnote"
                weight="semibold"
                tone="inherit"
                mono
                align="right"
                className={`inline-block w-[4ch] text-[10px] leading-none ${tone_class}`}
            >
                {rounded}%
            </Text>
        </div>
    )
}

export function NodesScreen() {
    const session = useController(session_controller, {
        events: ["change"]
    })

    const [is_sheet_open, set_is_sheet_open] = useState(false)
    const [editing_agent_id, set_editing_agent_id] = useState<string | null>(null)
    const [form_name, set_form_name] = useState("")
    const [form_hub, set_form_hub] = useState("")
    const [form_token, set_form_token] = useState("")
    const [show_tokens, set_show_tokens] = useState<Record<string, boolean>>({})
    const [copied_env_id, set_copied_env_id] = useState<string | null>(null)
    const [resources_agent_id, set_resources_agent_id] = useState<string | null>(null)
    const [is_config_sheet_open, set_is_config_sheet_open] = useState(false)
    const [delete_target, set_delete_target] = useState<AgentRecord | null>(null)

    const sorted_agents = get_sorted_agents(session)
    const online_count = sorted_agents.filter((a) => a.is_online).length
    const total_count = sorted_agents.length
    const total_running_tasks = get_total_running_tasks(session)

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

    const handle_open_resources = useCallback((agent_id: string) => {
        screen_switcher_controller.hide_toolbar()
        set_resources_agent_id(agent_id)
        void session_controller.refresh_agent_metrics(agent_id)
    }, [])

    const handle_close_resources = useCallback(() => {
        screen_switcher_controller.show_toolbar()
        set_resources_agent_id(null)
    }, [])

    const handle_open_config = useCallback(() => {
        screen_switcher_controller.hide_toolbar()
        set_is_config_sheet_open(true)
    }, [])

    const handle_close_config = useCallback(() => {
        screen_switcher_controller.show_toolbar()
        set_is_config_sheet_open(false)
    }, [])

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

    const handle_copy_env = async (agent: AgentRecord) => {
        try {
            await navigator.clipboard.writeText(format_node_env_export(agent.hub_url, agent.token))
            set_copied_env_id(agent.id)
            setTimeout(() => set_copied_env_id((prev) => (prev === agent.id ? null : prev)), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_open_terminal = (agent_id: string) => {
        pty_controller.select_node(agent_id)
        screen_switcher_controller.switch_screen("terminal")
    }

    const handle_open_exec = (agent_id: string) => {
        exec_controller.select_node(agent_id)
        screen_switcher_controller.switch_screen("exec")
    }

    const handle_open_tasks = () => {
        screen_switcher_controller.hide_toolbar()
        exec_controller.open_tasks_sheet()
    }

    return (
        <div className="flex flex-col px-4 pt-3 pb-24 gap-2 min-h-0">
            <ViewTopBar active_screen="nodes">
                <div className="flex-1 min-w-0 flex items-center gap-1.5 px-1">
                    <Badge tone="subtle" shape="pill" mono className="bg-background/60 px-2 gap-1 text-[11px] shrink-0">
                        <Wifi className="size-3" />
                        {online_count}/{total_count}
                    </Badge>

                    {total_running_tasks > 0 && (
                        <Button
                            variant="unstyled"
                            motion="press"
                            onClick={handle_open_tasks}
                            title="View running detached tasks"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-ui-warning-subtle text-ui-warning text-[11px] font-mono shrink-0"
                        >
                            <Layers className="size-3" />
                            <span>{total_running_tasks}</span>
                        </Button>
                    )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    <Button
                        variant="ghost"
                        shape="none"
                        motion="rubber"
                        onClick={handle_open_config}
                        title="Import / Export config.json"
                        aria-label="Import / Export config.json"
                        className="size-7 rounded-md text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <ArrowUpDown className="size-3.5" />
                    </Button>

                    <Button
                        variant="ghost"
                        shape="none"
                        motion="rubber"
                        click_effect={button_effects.spin(360)}
                        onClick={() => void session_controller.refresh_all_agents(true)}
                        disabled={session.is_refreshing || session.agent_ids.length === 0}
                        title="Refresh all"
                        aria-label="Refresh all"
                        className="size-7 rounded-md text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <RefreshCw className={`size-3.5 ${session.is_refreshing ? "animate-spin" : ""}`} />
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
                {sorted_agents.length === 0 ? (
                    <EmptyState
                        title="No nodes"
                        className="min-h-48 font-mono"
                        action={
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    onClick={handle_open_config}
                                    className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover font-mono"
                                >
                                    <ArrowUpDown className="size-3.5" />
                                    Import
                                </Button>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    click_effect={button_effects.bounce(1, 1.15)}
                                    onClick={handle_open_add_sheet}
                                    title="Add node"
                                    aria-label="Add node"
                                    className="rounded-lg font-mono"
                                >
                                    <Plus className="size-3.5" />
                                    Add
                                </Button>
                            </div>
                        }
                    />
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 content-start">
                        {sorted_agents.map((agent) => {
                            const is_revealed = !!show_tokens[agent.id]
                            const is_env_copied = copied_env_id === agent.id
                            const running_tasks = count_agent_running_tasks(agent)
                            const has_partial_channels =
                                !!agent.channels &&
                                (agent.channels.pty ||
                                    agent.channels.exec ||
                                    agent.channels.file ||
                                    agent.channels.forward)
                            const status_label = agent.is_online
                                ? "Online"
                                : agent.is_checking
                                  ? "Checking"
                                  : has_partial_channels
                                    ? "Partial"
                                    : agent.error
                                      ? "Error"
                                      : "Offline"
                            const peak_gpu =
                                agent.metrics && agent.metrics.gpus.length > 0
                                    ? Math.max(...agent.metrics.gpus.map((g) => g.utilization_percent))
                                    : null

                            return (
                                <div
                                    key={agent.id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() =>
                                        agent.is_online
                                            ? handle_open_resources(agent.id)
                                            : handle_open_edit_sheet(agent.id)
                                    }
                                    onKeyDown={(e) => {
                                        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                                            e.preventDefault()
                                            if (agent.is_online) {
                                                handle_open_resources(agent.id)
                                            } else {
                                                handle_open_edit_sheet(agent.id)
                                            }
                                        }
                                    }}
                                    className="p-3.5 rounded-2xl transition flex flex-col gap-2.5 cursor-pointer bg-ui-fill-subtle hover:bg-ui-fill-hover/60"
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span
                                                className={`size-2 rounded-full shrink-0 ${
                                                    agent.is_online
                                                        ? "bg-ui-success animate-pulse"
                                                        : agent.is_checking
                                                          ? "bg-ui-warning animate-pulse"
                                                          : "bg-foreground/20"
                                                }`}
                                            />
                                            <Text variant="body" weight="semibold" truncate>
                                                {agent.name}
                                            </Text>
                                            {agent.node_id && (
                                                <Badge
                                                    tone="subtle"
                                                    mono
                                                    className="hidden max-w-28 truncate bg-background/60 sm:inline-flex"
                                                >
                                                    {agent.node_id}
                                                </Badge>
                                            )}
                                            {running_tasks > 0 && (
                                                <Badge
                                                    tone="custom"
                                                    shape="pill"
                                                    mono
                                                    className="bg-ui-warning-subtle text-ui-warning px-1.5 text-[10px] shrink-0"
                                                >
                                                    {running_tasks} {running_tasks === 1 ? "task" : "tasks"}
                                                </Badge>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-2 shrink-0">
                                            {agent.is_online && agent.latency_ms !== null && (
                                                <Text variant="footnote" tone="secondary" mono>
                                                    {agent.latency_ms}ms
                                                </Text>
                                            )}
                                            <Text
                                                variant="caption"
                                                tone={agent.error && !agent.is_online ? "inherit" : "secondary"}
                                                mono
                                                className={
                                                    agent.error && !agent.is_online ? "text-ui-destructive" : undefined
                                                }
                                            >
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
                                                        toggle_show_token(agent.id)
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

                                    {agent.is_online && agent.metrics && (
                                        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[10px] font-mono px-0.5">
                                            <MiniMetricRing label="CPU" percent={agent.metrics.cpu.usage_percent} />
                                            <MiniMetricRing
                                                label="MEM"
                                                percent={usage_percent(
                                                    agent.metrics.memory.used_bytes,
                                                    agent.metrics.memory.total_bytes
                                                )}
                                            />
                                            {peak_gpu !== null && <MiniMetricRing label="GPU" percent={peak_gpu} />}
                                        </div>
                                    )}

                                    <div
                                        className="flex items-center justify-between gap-2 pt-0.5"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <div className="flex items-center gap-1">
                                            {agent.is_online && (
                                                <>
                                                    <Button
                                                        variant="ghost"
                                                        shape="none"
                                                        motion="rubber"
                                                        click_effect={button_effects.bounce(1, 1.15)}
                                                        onClick={() => handle_open_terminal(agent.id)}
                                                        title="Open Terminal"
                                                        aria-label="Open Terminal"
                                                        className="size-7 rounded-lg bg-background/80 hover:bg-background text-ui-label-strong"
                                                    >
                                                        <Terminal className="size-3.5" />
                                                    </Button>

                                                    <Button
                                                        variant="ghost"
                                                        shape="none"
                                                        motion="rubber"
                                                        click_effect={button_effects.bounce(1, 1.15)}
                                                        onClick={() => handle_open_exec(agent.id)}
                                                        title="Run Command / Task"
                                                        aria-label="Run Command / Task"
                                                        className="size-7 rounded-lg bg-background/80 hover:bg-background text-ui-label-strong"
                                                    >
                                                        <Zap className="size-3.5" />
                                                    </Button>

                                                    <Button
                                                        variant="ghost"
                                                        shape="none"
                                                        motion="rubber"
                                                        onClick={() => handle_open_resources(agent.id)}
                                                        title="Resources"
                                                        aria-label="Resources"
                                                        className="size-7 rounded-lg"
                                                    >
                                                        <Cpu className="size-3.5" />
                                                    </Button>
                                                </>
                                            )}

                                            <Button
                                                variant="ghost"
                                                shape="none"
                                                motion="rubber"
                                                onClick={() => void handle_copy_env(agent)}
                                                title={is_env_copied ? "Copied env export" : "Copy env export"}
                                                aria-label={is_env_copied ? "Copied env export" : "Copy env export"}
                                                className="size-7 rounded-lg"
                                            >
                                                {is_env_copied ? (
                                                    <Check className="size-3.5 text-ui-success" />
                                                ) : (
                                                    <Copy className="size-3.5" />
                                                )}
                                            </Button>

                                            <Button
                                                variant="ghost"
                                                shape="none"
                                                motion="rubber"
                                                click_effect={button_effects.bounce(1, 1.15)}
                                                onClick={() => {
                                                    if (agent.is_checking) return
                                                    void session_controller.refresh_agent(agent.id)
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
                                                onClick={() => handle_open_edit_sheet(agent.id)}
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
                                            onClick={() => set_delete_target(agent)}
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

            <NodeResourcesSheet agent_id={resources_agent_id} on_close={handle_close_resources} />
            <NodeConfigSheet open={is_config_sheet_open} on_close={handle_close_config} />

            <Alert
                open={Boolean(delete_target)}
                on_close={() => set_delete_target(null)}
                title="Delete Node"
                message={delete_target ? `Remove "${delete_target.name}" from this device?` : ""}
                actions={[
                    { key: "cancel", label: "Cancel" },
                    {
                        key: "delete",
                        label: "Delete",
                        primary: true,
                        on_click: () => {
                            if (!delete_target) return
                            session_controller.remove_agent(delete_target.id)
                        }
                    }
                ]}
            />
        </div>
    )
}

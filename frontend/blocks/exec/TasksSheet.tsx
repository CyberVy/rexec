"use client"

import {
    ArrowLeft,
    Check,
    CheckCircle2,
    Copy,
    Layers,
    Loader2,
    Plus,
    RefreshCw,
    Server,
    Square,
    X,
    XCircle
} from "lucide-react"
import { useCallback, useState } from "react"
import type { TaskInfo } from "@caller/sdk"
import { useController } from "@/components/hooks"
import {
    Alert,
    Badge,
    Button,
    button_effects,
    EmptyState,
    FullscreenSheet,
    List,
    ListRow,
    Text,
    screen_switcher_controller
} from "@/components"
import { describe_command, format_bytes, format_duration } from "@/core/format"
import { exec_controller } from "@/core/controllers/exec_controller"
import {
    count_agent_running_tasks,
    get_online_agents,
    get_total_running_tasks,
    session_controller,
    type AgentRecord
} from "@/core/controllers/session_controller"

interface KillTarget {
    agent: AgentRecord
    task: TaskInfo
}

function format_task_status(task: TaskInfo): string {
    const elapsed = format_duration((task.ended_at ?? Date.now()) - task.started_at)
    if (task.status === "running") {
        return `running · ${elapsed}`
    }
    if (task.exit_code !== null) {
        return `exit ${task.exit_code} · ${elapsed}`
    }
    if (task.signal) {
        return `${task.signal} · ${elapsed}`
    }
    return `exited · ${elapsed}`
}

function render_task_icon(task: TaskInfo) {
    if (task.status === "running") {
        return <Loader2 className="size-3.5 animate-spin text-ui-warning shrink-0" />
    }
    if (task.exit_code === 0) {
        return <CheckCircle2 className="size-3.5 text-ui-success shrink-0" />
    }
    if (task.exit_code !== null) {
        return <XCircle className="size-3.5 text-ui-destructive shrink-0" />
    }
    return <Square className="size-3.5 text-ui-warning shrink-0" />
}

export function TasksSheet() {
    const exec_state = useController(exec_controller, {
        events: ["change"]
    })
    const session_state = useController(session_controller, {
        events: ["change"]
    })

    const [copied_key, set_copied_key] = useState<string | null>(null)
    const [kill_target, set_kill_target] = useState<KillTarget | null>(null)
    const [quick_run_agent, set_quick_run_agent] = useState<AgentRecord | null>(null)

    const online_agents = get_online_agents(session_state)
    const groups = online_agents.filter((agent) => agent.tasks.length > 0 || agent.tasks_error !== null)
    const is_loading = online_agents.some((agent) => !agent.tasks_loaded)
    const total_running = get_total_running_tasks(session_state)
    const has_overlay = Boolean(exec_state.log_viewer || kill_target || quick_run_agent)

    const handle_close = useCallback(() => {
        set_kill_target(null)
        set_quick_run_agent(null)
        exec_controller.close_tasks_sheet()
        if (!exec_controller.state.log_viewer) {
            screen_switcher_controller.show_toolbar()
        }
    }, [])

    const handle_open_logs = (agent_id: string, task: TaskInfo) => {
        screen_switcher_controller.hide_toolbar()
        void exec_controller.open_task_logs(agent_id, task)
    }

    const handle_copy_cmd = async (key: string, cmd: string) => {
        try {
            await navigator.clipboard.writeText(cmd)
            set_copied_key(key)
            setTimeout(() => set_copied_key((prev) => (prev === key ? null : prev)), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_go_nodes = () => {
        handle_close()
        screen_switcher_controller.switch_screen("nodes")
    }

    return (
        <>
            <FullscreenSheet
                open={exec_state.is_tasks_sheet_open}
                on_close={handle_close}
                enable_escape={!has_overlay}
                z_index={50}
                duration={250}
                safe_inset
            >
                <div className="flex flex-col w-full h-full">
                    {/* Header */}
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between gap-2 border-b border-ui-separator shrink-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <Layers className="size-4.5 text-foreground shrink-0" />
                            <Text variant="headline" mono truncate>
                                Tasks
                            </Text>
                            {total_running > 0 && (
                                <Badge
                                    tone="custom"
                                    shape="pill"
                                    mono
                                    className="px-2 text-[11px] bg-ui-warning-subtle text-ui-warning shrink-0"
                                >
                                    {total_running} running
                                </Badge>
                            )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                motion="rubber"
                                click_effect={button_effects.spin(360)}
                                onClick={() => void session_controller.refresh_all_tasks()}
                                disabled={online_agents.length === 0}
                                title="Refresh tasks"
                                aria-label="Refresh tasks"
                                className="rounded-lg"
                            >
                                <RefreshCw className="size-4" />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                motion="rubber"
                                onClick={handle_close}
                                className="rounded-lg"
                                title="Close"
                                aria-label="Close"
                            >
                                <X className="size-5" />
                            </Button>
                        </div>
                    </div>

                    {/* Body */}
                    <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                        <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 flex flex-col gap-3 font-mono">
                            {session_state.agent_ids.length === 0 ? (
                                <EmptyState
                                    title="No nodes"
                                    className="min-h-48 font-mono"
                                    action={
                                        <Button
                                            variant="primary"
                                            size="sm"
                                            shape="none"
                                            motion="rubber"
                                            onClick={handle_go_nodes}
                                            className="rounded-lg font-mono"
                                        >
                                            <span className="inline-flex items-center gap-1.5">
                                                <Server className="size-3.5" />
                                                <span>Add Node</span>
                                            </span>
                                        </Button>
                                    }
                                />
                            ) : online_agents.length === 0 ? (
                                <EmptyState title="No online nodes" className="min-h-48 font-mono" />
                            ) : groups.length === 0 ? (
                                <EmptyState
                                    title={is_loading ? "Loading tasks..." : "No detached tasks"}
                                    glow={is_loading}
                                    className="min-h-48 font-mono"
                                    action={
                                        !is_loading ? (
                                            <Button
                                                variant="primary"
                                                size="sm"
                                                shape="none"
                                                motion="rubber"
                                                click_effect={button_effects.bounce(1, 1.15)}
                                                onClick={() => set_quick_run_agent(online_agents[0] ?? null)}
                                                className="rounded-lg font-mono"
                                            >
                                                <span className="inline-flex items-center gap-1.5">
                                                    <Plus className="size-3.5" />
                                                    <span>New Task</span>
                                                </span>
                                            </Button>
                                        ) : undefined
                                    }
                                />
                            ) : (
                                groups.map((agent) => {
                                    const running = count_agent_running_tasks(agent)
                                    const sorted_tasks = [...agent.tasks].sort((a, b) => {
                                        if (a.status !== b.status) {
                                            return a.status === "running" ? -1 : 1
                                        }
                                        return b.started_at - a.started_at
                                    })

                                    return (
                                        <div key={agent.id} className="flex flex-col gap-1.5">
                                            <div className="flex items-center justify-between gap-2 px-1">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span className="size-2 rounded-full bg-ui-success shrink-0" />
                                                    <Text variant="caption" weight="semibold" mono truncate>
                                                        {agent.name}
                                                    </Text>
                                                    <Badge
                                                        tone="subtle"
                                                        shape="pill"
                                                        mono
                                                        className="px-2 text-[10px] shrink-0"
                                                    >
                                                        {running > 0
                                                            ? `${running} running · ${agent.tasks.length}`
                                                            : `${agent.tasks.length}`}
                                                    </Badge>
                                                </div>

                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    shape="none"
                                                    motion="rubber"
                                                    click_effect={button_effects.bounce(1, 1.15)}
                                                    onClick={() => set_quick_run_agent(agent)}
                                                    title={`Start detached task on ${agent.name}`}
                                                    aria-label={`Start detached task on ${agent.name}`}
                                                    className="size-6 rounded-md text-ui-label-secondary hover:text-ui-label-strong"
                                                >
                                                    <Plus className="size-3.5" />
                                                </Button>
                                            </div>

                                            {agent.tasks_error ? (
                                                <Text
                                                    as="div"
                                                    variant="caption"
                                                    tone="inherit"
                                                    mono
                                                    className="p-2.5 rounded-xl bg-ui-destructive-subtle text-ui-destructive"
                                                >
                                                    {agent.tasks_error}
                                                </Text>
                                            ) : (
                                                <List
                                                    inset={false}
                                                    className="rounded-xl bg-ui-fill-subtle overflow-hidden"
                                                >
                                                    {sorted_tasks.map((task) => {
                                                        const row_key = `${agent.id}:${task.task_id}`
                                                        const is_copied = copied_key === row_key
                                                        return (
                                                            <ListRow
                                                                key={row_key}
                                                                size="sm"
                                                                variant="plain"
                                                                on_click={() => handle_open_logs(agent.id, task)}
                                                                leading={render_task_icon(task)}
                                                                title={
                                                                    <Text
                                                                        variant="caption"
                                                                        weight="medium"
                                                                        tone="inherit"
                                                                        mono
                                                                        truncate
                                                                    >
                                                                        {describe_command(task.cmd)}
                                                                    </Text>
                                                                }
                                                                subtitle={
                                                                    <Text
                                                                        variant="footnote"
                                                                        tone="secondary"
                                                                        mono
                                                                        truncate
                                                                        className="inline-flex items-center gap-1.5"
                                                                    >
                                                                        <span>{format_task_status(task)}</span>
                                                                        <span>·</span>
                                                                        <span>{format_bytes(task.log_bytes)}</span>
                                                                        {task.cwd && (
                                                                            <>
                                                                                <span>·</span>
                                                                                <span className="truncate">
                                                                                    {task.cwd}
                                                                                </span>
                                                                            </>
                                                                        )}
                                                                    </Text>
                                                                }
                                                                trailing={
                                                                    <div
                                                                        className="flex items-center gap-1 shrink-0"
                                                                        onClick={(e) => e.stopPropagation()}
                                                                    >
                                                                        <Button
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            shape="none"
                                                                            onClick={() =>
                                                                                void handle_copy_cmd(row_key, task.cmd)
                                                                            }
                                                                            title={
                                                                                is_copied ? "Copied" : "Copy command"
                                                                            }
                                                                            aria-label={
                                                                                is_copied ? "Copied" : "Copy command"
                                                                            }
                                                                            className="size-7 rounded-lg text-ui-label-secondary hover:text-ui-label-strong"
                                                                        >
                                                                            {is_copied ? (
                                                                                <Check className="size-3.5" />
                                                                            ) : (
                                                                                <Copy className="size-3.5" />
                                                                            )}
                                                                        </Button>
                                                                        {task.status === "running" && (
                                                                            <Button
                                                                                variant="ghost"
                                                                                size="icon"
                                                                                shape="none"
                                                                                onClick={() =>
                                                                                    set_kill_target({ agent, task })
                                                                                }
                                                                                title="Kill task"
                                                                                aria-label="Kill task"
                                                                                className="size-7 rounded-lg text-ui-label-tertiary hover:bg-ui-destructive-subtle hover:text-ui-destructive"
                                                                            >
                                                                                <Square className="size-3.5" />
                                                                            </Button>
                                                                        )}
                                                                    </div>
                                                                }
                                                            />
                                                        )
                                                    })}
                                                </List>
                                            )}
                                        </div>
                                    )
                                })
                            )}
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 my-2 shrink-0">
                        <div />
                        {online_agents.length > 0 ? (
                            <Button
                                variant="outline"
                                shape="pill"
                                motion="glass"
                                click_effect={button_effects.bounce(1, 1.15)}
                                className="px-5 h-10"
                                onClick={() => set_quick_run_agent(online_agents[0] ?? null)}
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Plus className="size-3.5" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        New Task
                                    </Text>
                                </span>
                            </Button>
                        ) : (
                            <div />
                        )}
                        <Button
                            variant="outline"
                            shape="pill"
                            motion="glass"
                            click_effect={button_effects.nudge(-4, 0)}
                            className="justify-self-end w-16 h-10"
                            onClick={handle_close}
                            title="Back"
                            aria-label="Back"
                        >
                            <ArrowLeft className="size-4.5" />
                        </Button>
                    </div>
                </div>
            </FullscreenSheet>

            <Alert
                open={Boolean(kill_target)}
                on_close={() => set_kill_target(null)}
                z_index={60}
                title="Kill Task"
                message={
                    kill_target
                        ? `Terminate task on ${kill_target.agent.name}?\n${describe_command(kill_target.task.cmd)}`
                        : ""
                }
                actions={[
                    { key: "cancel", label: "Cancel" },
                    {
                        key: "kill",
                        label: "Kill",
                        primary: true,
                        on_click: () => {
                            if (!kill_target) return
                            void session_controller.kill_task(kill_target.agent.id, kill_target.task.task_id)
                        }
                    }
                ]}
            />

            <Alert
                open={Boolean(quick_run_agent)}
                on_close={() => set_quick_run_agent(null)}
                z_index={60}
                title={quick_run_agent ? `New Task · ${quick_run_agent.name}` : "New Task"}
                text_field={{
                    placeholder: "Shell command (e.g. python train.py)"
                }}
                actions={[
                    { key: "cancel", label: "Cancel" },
                    {
                        key: "start",
                        label: "Start",
                        primary: true,
                        is_disabled: (val) => !val.trim(),
                        on_click: (val) => {
                            if (!quick_run_agent) return
                            screen_switcher_controller.hide_toolbar()
                            void exec_controller.run_detached(val.trim(), undefined, quick_run_agent.id)
                        }
                    }
                ]}
            />
        </>
    )
}

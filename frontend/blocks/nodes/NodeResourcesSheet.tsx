"use client"

import {
    ArrowLeft,
    Check,
    Copy,
    Cpu,
    HardDrive,
    Layers,
    MemoryStick,
    RefreshCw,
    Terminal,
    Thermometer,
    X,
    Zap
} from "lucide-react"
import { useState } from "react"
import { useController } from "@/components/hooks"
import {
    Badge,
    Button,
    button_effects,
    EmptyState,
    FullscreenSheet,
    Text,
    screen_switcher_controller
} from "@/components"
import { format_bytes, format_duration, format_ratio, get_usage_tone, usage_percent } from "@/core/format"
import { format_node_env_export } from "@/core/node_config"
import { exec_controller } from "@/core/controllers/exec_controller"
import { pty_controller } from "@/core/controllers/pty_controller"
import { count_agent_running_tasks, session_controller } from "@/core/controllers/session_controller"

export interface NodeResourcesSheetProps {
    agent_id: string | null
    on_close: () => void
}

function get_meter_fill_class(percent: number): string {
    const tone = get_usage_tone(percent)
    if (tone === "destructive") return "bg-ui-destructive"
    if (tone === "warning") return "bg-ui-warning"
    return "bg-ui-fill-solid"
}

function get_meter_text_class(percent: number): string {
    const tone = get_usage_tone(percent)
    if (tone === "destructive") return "text-ui-destructive"
    if (tone === "warning") return "text-ui-warning"
    return "text-ui-label-strong"
}

function MetricMeter({ percent }: { percent: number }) {
    const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0))
    return (
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-ui-fill-strong">
            <div
                className={`absolute inset-y-0 left-0 w-full origin-left ${get_meter_fill_class(clamped)}`}
                style={{ transform: `scaleX(${clamped / 100})` }}
            />
        </div>
    )
}

export function NodeResourcesSheet({ agent_id, on_close }: NodeResourcesSheetProps) {
    const session = useController(session_controller, {
        events: ["change"]
    })
    const [copied_env, set_copied_env] = useState(false)

    const agent = agent_id ? session.agents[agent_id] : null
    const is_online = agent?.status === "online"
    const is_refreshing = Boolean(agent && (agent.status === "checking" || agent.is_refreshing))
    const metrics = agent?.metrics ?? null
    const running_tasks = agent ? count_agent_running_tasks(agent) : 0

    const handle_copy_env = async () => {
        if (!agent) return
        try {
            await navigator.clipboard.writeText(format_node_env_export(agent.hub_url, agent.token))
            set_copied_env(true)
            setTimeout(() => set_copied_env(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_open_terminal = () => {
        if (!agent) return
        on_close()
        pty_controller.select_node(agent.id)
        screen_switcher_controller.switch_screen("terminal")
    }

    const handle_open_exec = () => {
        if (!agent) return
        on_close()
        exec_controller.select_node(agent.id)
        screen_switcher_controller.switch_screen("exec")
    }

    const handle_open_tasks = () => {
        if (!agent) return
        on_close()
        screen_switcher_controller.hide_toolbar()
        exec_controller.open_tasks_sheet()
    }

    return (
        <FullscreenSheet open={Boolean(agent)} on_close={on_close} duration={250} safe_inset>
            {agent && (
                <div className="flex flex-col w-full h-full">
                    {/* Header */}
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between gap-2 border-b border-ui-separator shrink-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <span
                                className={`size-2.5 rounded-full shrink-0 ${
                                    is_online
                                        ? "bg-ui-success animate-pulse"
                                        : agent.status === "checking"
                                          ? "bg-ui-warning animate-pulse"
                                          : agent.status === "partial"
                                            ? "bg-ui-warning"
                                            : agent.status === "error"
                                              ? "bg-ui-destructive"
                                              : "bg-foreground/25"
                                }`}
                            />
                            <Text variant="headline" mono truncate>
                                {agent.name}
                            </Text>
                            {is_online && agent.latency_ms !== null && (
                                <Badge tone="subtle" shape="pill" mono className="px-2 text-[11px] shrink-0">
                                    {agent.latency_ms}ms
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
                                onClick={() => void session_controller.refresh_agent(agent.id)}
                                title="Refresh node"
                                aria-label="Refresh node"
                                className="rounded-lg"
                            >
                                <RefreshCw className={`size-4 ${is_refreshing ? "animate-spin" : ""}`} />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                shape="none"
                                motion="rubber"
                                onClick={on_close}
                                className="rounded-lg"
                                title="Close"
                                aria-label="Close"
                            >
                                <X className="size-5" />
                            </Button>
                        </div>
                    </div>

                    {/* Content */}
                    <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                        <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-4 flex flex-col gap-3 font-mono">
                            {/* Quick Actions */}
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    variant="primary"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    disabled={!is_online}
                                    onClick={handle_open_terminal}
                                    className="rounded-lg font-mono"
                                >
                                    <Terminal className="size-3.5" />
                                    Terminal
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    disabled={!is_online}
                                    onClick={handle_open_exec}
                                    className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover font-mono"
                                >
                                    <Zap className="size-3.5" />
                                    Exec
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    disabled={!is_online}
                                    onClick={handle_open_tasks}
                                    className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover font-mono"
                                >
                                    <Layers className="size-3.5" />
                                    Tasks{running_tasks > 0 ? ` (${running_tasks})` : ""}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    shape="none"
                                    motion="rubber"
                                    onClick={handle_copy_env}
                                    className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover font-mono"
                                >
                                    {copied_env ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                    {copied_env ? "Copied Env" : "Copy Env"}
                                </Button>
                            </div>

                            {/* System Meta */}
                            <div className="p-3 rounded-xl bg-ui-fill-subtle flex flex-col gap-1.5 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Text variant="footnote" tone="secondary" mono>
                                        System
                                    </Text>
                                    <Text variant="caption" mono>
                                        {metrics
                                            ? `${metrics.platform} · up ${format_duration(metrics.uptime_sec * 1000)}`
                                            : is_online
                                              ? "Online"
                                              : agent.status === "checking"
                                                ? "Checking"
                                                : agent.status === "partial"
                                                  ? "Partial"
                                                  : agent.error || "Offline"}
                                    </Text>
                                </div>
                                {agent.node_id && (
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <Text variant="footnote" tone="secondary" mono>
                                            Agent ID
                                        </Text>
                                        <Text variant="caption" mono>
                                            {agent.node_id}
                                        </Text>
                                    </div>
                                )}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Text variant="footnote" tone="secondary" mono>
                                        Hub
                                    </Text>
                                    <Text variant="caption" mono truncate className="max-w-xs sm:max-w-md">
                                        {agent.hub_url}
                                    </Text>
                                </div>
                                {agent.channels && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                        <Text variant="footnote" tone="secondary" mono>
                                            Channels
                                        </Text>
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
                                    </div>
                                )}
                            </div>

                            {/* Resources */}
                            {!is_online ? (
                                <EmptyState
                                    title={
                                        agent.status === "checking"
                                            ? "Checking node..."
                                            : agent.status === "error"
                                              ? agent.error || "Node unreachable."
                                              : "Node is offline."
                                    }
                                    glow={agent.status === "checking"}
                                    className="min-h-40 font-mono"
                                />
                            ) : agent.metrics_error && !metrics ? (
                                <EmptyState title={agent.metrics_error} className="min-h-40 font-mono" />
                            ) : !metrics ? (
                                <EmptyState title="Loading resources..." glow className="min-h-40 font-mono" />
                            ) : (
                                <>
                                    {/* CPU */}
                                    <div className="p-3.5 rounded-2xl bg-ui-fill-subtle flex flex-col gap-2">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-2">
                                                <Cpu className="size-4 text-ui-label-secondary" />
                                                <Text variant="caption" weight="semibold" mono>
                                                    CPU
                                                </Text>
                                                <Text variant="footnote" tone="secondary" mono>
                                                    {metrics.cpu.cores} cores
                                                </Text>
                                            </div>
                                            <Text
                                                variant="caption"
                                                weight="semibold"
                                                tone="inherit"
                                                mono
                                                align="right"
                                                className={`inline-block min-w-[4ch] ${get_meter_text_class(metrics.cpu.usage_percent)}`}
                                            >
                                                {Math.round(metrics.cpu.usage_percent)}%
                                            </Text>
                                        </div>
                                        <MetricMeter percent={metrics.cpu.usage_percent} />
                                        {metrics.cpu.load_avg && (
                                            <Text variant="footnote" tone="secondary" mono>
                                                Load: {metrics.cpu.load_avg.map((v) => v.toFixed(2)).join(" / ")}
                                            </Text>
                                        )}
                                    </div>

                                    {/* Memory */}
                                    <div className="p-3.5 rounded-2xl bg-ui-fill-subtle flex flex-col gap-2">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-2">
                                                <MemoryStick className="size-4 text-ui-label-secondary" />
                                                <Text variant="caption" weight="semibold" mono>
                                                    Memory
                                                </Text>
                                            </div>
                                            <Text
                                                variant="caption"
                                                weight="semibold"
                                                tone="inherit"
                                                mono
                                                align="right"
                                                className={`inline-block min-w-[4ch] ${get_meter_text_class(
                                                    usage_percent(metrics.memory.used_bytes, metrics.memory.total_bytes)
                                                )}`}
                                            >
                                                {format_ratio(metrics.memory.used_bytes, metrics.memory.total_bytes)}
                                            </Text>
                                        </div>
                                        <MetricMeter
                                            percent={usage_percent(
                                                metrics.memory.used_bytes,
                                                metrics.memory.total_bytes
                                            )}
                                        />
                                        <Text variant="footnote" tone="secondary" mono>
                                            {format_bytes(metrics.memory.used_bytes)} /{" "}
                                            {format_bytes(metrics.memory.total_bytes)}
                                        </Text>
                                    </div>

                                    {/* GPUs */}
                                    {metrics.gpus.length > 0 && (
                                        <div className="flex flex-col gap-2">
                                            {metrics.gpus.map((gpu) => {
                                                const vram_pct = usage_percent(
                                                    gpu.memory_used_bytes,
                                                    gpu.memory_total_bytes
                                                )
                                                return (
                                                    <div
                                                        key={gpu.index}
                                                        className="p-3.5 rounded-2xl bg-ui-fill-subtle flex flex-col gap-2.5"
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <Text variant="caption" weight="semibold" mono truncate>
                                                                GPU {gpu.index}: {gpu.name}
                                                            </Text>
                                                            {gpu.temperature_celsius !== undefined && (
                                                                <Badge
                                                                    tone="subtle"
                                                                    shape="pill"
                                                                    mono
                                                                    className="gap-1 shrink-0"
                                                                >
                                                                    <Thermometer className="size-3" />
                                                                    {gpu.temperature_celsius}°C
                                                                </Badge>
                                                            )}
                                                        </div>

                                                        <div className="flex flex-col gap-1">
                                                            <div className="flex items-center justify-between text-[11px]">
                                                                <Text variant="footnote" tone="secondary" mono>
                                                                    Compute
                                                                </Text>
                                                                <Text
                                                                    variant="footnote"
                                                                    weight="semibold"
                                                                    tone="inherit"
                                                                    mono
                                                                    align="right"
                                                                    className={`inline-block min-w-[4ch] ${get_meter_text_class(
                                                                        gpu.utilization_percent
                                                                    )}`}
                                                                >
                                                                    {Math.round(gpu.utilization_percent)}%
                                                                </Text>
                                                            </div>
                                                            <MetricMeter percent={gpu.utilization_percent} />
                                                        </div>

                                                        <div className="flex flex-col gap-1">
                                                            <div className="flex items-center justify-between text-[11px]">
                                                                <Text variant="footnote" tone="secondary" mono>
                                                                    VRAM · {format_bytes(gpu.memory_used_bytes)} /{" "}
                                                                    {format_bytes(gpu.memory_total_bytes)}
                                                                </Text>
                                                                <Text
                                                                    variant="footnote"
                                                                    weight="semibold"
                                                                    tone="inherit"
                                                                    mono
                                                                    align="right"
                                                                    className={`inline-block min-w-[4ch] ${get_meter_text_class(vram_pct)}`}
                                                                >
                                                                    {Math.round(vram_pct)}%
                                                                </Text>
                                                            </div>
                                                            <MetricMeter percent={vram_pct} />
                                                        </div>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    )}

                                    {/* Disks */}
                                    {metrics.disks.length > 0 && (
                                        <div className="p-3.5 rounded-2xl bg-ui-fill-subtle flex flex-col gap-2.5">
                                            <div className="flex items-center gap-2">
                                                <HardDrive className="size-4 text-ui-label-secondary" />
                                                <Text variant="caption" weight="semibold" mono>
                                                    Disks
                                                </Text>
                                            </div>
                                            {metrics.disks.map((disk) => {
                                                const pct = usage_percent(disk.used_bytes, disk.total_bytes)
                                                return (
                                                    <div key={disk.mount} className="flex flex-col gap-1">
                                                        <div className="flex items-center justify-between gap-2 text-[11px]">
                                                            <Text variant="footnote" mono truncate>
                                                                {disk.mount}
                                                            </Text>
                                                            <div className="flex items-center gap-2 shrink-0">
                                                                <Text variant="footnote" tone="secondary" mono>
                                                                    {format_bytes(disk.used_bytes)} /{" "}
                                                                    {format_bytes(disk.total_bytes)}
                                                                </Text>
                                                                <Text
                                                                    variant="footnote"
                                                                    weight="semibold"
                                                                    tone="inherit"
                                                                    mono
                                                                    align="right"
                                                                    className={`inline-block min-w-[4ch] ${get_meter_text_class(pct)}`}
                                                                >
                                                                    {Math.round(pct)}%
                                                                </Text>
                                                            </div>
                                                        </div>
                                                        <MetricMeter percent={pct} />
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="flex justify-end px-2 my-2 shrink-0">
                        <Button
                            variant="outline"
                            shape="pill"
                            motion="glass"
                            click_effect={button_effects.nudge(-4, 0)}
                            className="w-16 h-10"
                            onClick={on_close}
                            title="Back"
                            aria-label="Back"
                        >
                            <ArrowLeft className="size-4.5" />
                        </Button>
                    </div>
                </div>
            )}
        </FullscreenSheet>
    )
}

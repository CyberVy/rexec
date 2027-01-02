"use client"

import { ChevronDown, Server } from "lucide-react"
import { useState } from "react"
import { useController } from "@/components/hooks"
import { Button, Menu, Popover, Text, screen_switcher_controller } from "@/components"
import type { PopoverPosition } from "@/components"
import { summarize_metrics } from "@/core/format"
import { count_agent_running_tasks, get_sorted_agents, session_controller } from "@/core/controllers/session_controller"

export interface NodePickerButtonProps {
    selected_node_id: string | null
    on_select: (node_id: string) => void
    placeholder?: string
    disabled?: boolean
    position?: PopoverPosition
    className?: string
}

export function NodePickerButton({
    selected_node_id,
    on_select,
    placeholder = "Select Node",
    disabled = false,
    position = "bottom-left",
    className
}: NodePickerButtonProps) {
    const session_state = useController(session_controller, {
        events: ["change"]
    })
    const [is_open, set_is_open] = useState(false)

    const sorted_agents = get_sorted_agents(session_state)
    const selected_agent = selected_node_id ? session_state.agents[selected_node_id] : null

    if (sorted_agents.length === 0) {
        return (
            <Button
                variant="ghost"
                shape="none"
                motion="glass"
                onClick={() => screen_switcher_controller.switch_screen("nodes")}
                title="Add a remote node"
                className={`h-7 px-2 rounded-lg text-[11px] shrink-0 bg-background/50 hover:bg-background/80 text-ui-label-secondary hover:text-ui-label-strong ${className ?? ""}`}
            >
                <span className="inline-flex items-center gap-1.5">
                    <Server className="size-3 shrink-0" />
                    <Text variant="footnote" tone="inherit" mono>
                        Add Node
                    </Text>
                </span>
            </Button>
        )
    }

    return (
        <Popover
            open={is_open}
            on_close={() => set_is_open(false)}
            position={position}
            panel_class_name="w-60 max-w-[80vw]"
            trigger={
                <Button
                    variant="ghost"
                    shape="none"
                    motion="glass"
                    disabled={disabled}
                    onClick={() => set_is_open((prev) => !prev)}
                    aria-expanded={is_open}
                    title={
                        selected_agent
                            ? `${selected_agent.name} (${selected_agent.is_online ? "Online" : "Offline"})`
                            : placeholder
                    }
                    className={`h-7 px-2 rounded-lg text-[11px] max-w-36 sm:max-w-44 shrink-0 bg-background/50 hover:bg-background/80 text-ui-label-secondary hover:text-ui-label-strong ${className ?? ""}`}
                >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span
                            className={`size-2 rounded-full shrink-0 ${
                                selected_agent?.is_online
                                    ? "bg-ui-success"
                                    : selected_agent?.is_checking
                                      ? "bg-ui-warning animate-pulse"
                                      : "bg-foreground/30"
                            }`}
                        />
                        <Text variant="footnote" tone="inherit" mono truncate>
                            {selected_agent ? selected_agent.name : placeholder}
                        </Text>
                        <ChevronDown className="size-3 shrink-0 text-ui-label-tertiary" />
                    </span>
                </Button>
            }
        >
            <Menu
                selected_key={selected_node_id ?? undefined}
                sections={[
                    {
                        key: "nodes",
                        title: "Remote Nodes",
                        items: sorted_agents.map((agent) => {
                            const running_tasks = count_agent_running_tasks(agent)
                            const desc_parts: string[] = []
                            if (agent.is_online) {
                                if (running_tasks > 0) {
                                    desc_parts.push(running_tasks === 1 ? "1 task" : `${running_tasks} tasks`)
                                }
                                if (agent.metrics) {
                                    desc_parts.push(summarize_metrics(agent.metrics))
                                } else if (agent.latency_ms !== null) {
                                    desc_parts.push(`${agent.latency_ms}ms`)
                                } else if (desc_parts.length === 0) {
                                    desc_parts.push("online")
                                }
                            } else if (agent.is_checking) {
                                desc_parts.push("checking...")
                            } else {
                                desc_parts.push(agent.error ? "error" : "offline")
                            }

                            return {
                                key: agent.id,
                                label: agent.name,
                                description: desc_parts.join(" · "),
                                icon: (
                                    <span
                                        className={`size-2 rounded-full ${
                                            agent.is_online
                                                ? "bg-ui-success"
                                                : agent.is_checking
                                                  ? "bg-ui-warning animate-pulse"
                                                  : "bg-foreground/25"
                                        }`}
                                    />
                                ),
                                on_click: () => {
                                    on_select(agent.id)
                                    set_is_open(false)
                                }
                            }
                        })
                    },
                    {
                        key: "manage",
                        items: [
                            {
                                key: "__manage_nodes__",
                                label: "Manage Nodes",
                                icon: <Server className="size-3.5" />,
                                on_click: () => {
                                    set_is_open(false)
                                    screen_switcher_controller.switch_screen("nodes")
                                }
                            }
                        ]
                    }
                ]}
                className="font-mono"
            />
        </Popover>
    )
}

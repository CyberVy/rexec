"use client"

import { Terminal, Zap, Server } from "lucide-react"
import type { ReactNode } from "react"
import { Button, Text, screen_switcher_controller } from "@/components"

export type TopBarViewId = "terminal" | "exec" | "nodes"

export interface ViewTopBarProps {
    active_screen: TopBarViewId
    children?: ReactNode
    notice?: ReactNode
}

const TOP_BAR_SCREENS: { id: TopBarViewId; label: string }[] = [
    { id: "terminal", label: "Terminal" },
    { id: "exec", label: "Exec" },
    { id: "nodes", label: "Nodes" }
]

export function ViewTopBar({ active_screen, children, notice }: ViewTopBarProps) {
    return (
        <div className="flex flex-col gap-1 px-1.5 py-1 rounded-xl bg-ui-fill-subtle text-xs font-mono shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
                <div
                    role="tablist"
                    aria-label="Views"
                    className="inline-flex items-center p-0.5 h-7 rounded-lg bg-background/60 shrink-0"
                >
                    {TOP_BAR_SCREENS.map((view) => {
                        const is_active = view.id === active_screen
                        return (
                            <Button
                                key={view.id}
                                type="button"
                                variant="unstyled"
                                motion={is_active ? "none" : "press"}
                                role="tab"
                                aria-selected={is_active}
                                aria-label={view.label}
                                title={view.label}
                                onClick={
                                    is_active ? undefined : () => screen_switcher_controller.switch_screen(view.id)
                                }
                                className={`h-full px-1.5 rounded-md inline-flex items-center justify-center gap-1 ${
                                    is_active
                                        ? "bg-ui-fill-active text-ui-label-strong"
                                        : "text-ui-label-secondary hover:text-ui-label-strong hover:bg-ui-fill-hover"
                                }`}
                            >
                                {view.id === "terminal" ? (
                                    <Terminal className="size-3.5 shrink-0" />
                                ) : view.id === "exec" ? (
                                    <Zap className="size-3.5 shrink-0" />
                                ) : (
                                    <Server className="size-3.5 shrink-0" />
                                )}
                                <Text
                                    variant="footnote"
                                    weight={is_active ? "medium" : "normal"}
                                    tone="inherit"
                                    mono
                                    className="hidden md:inline"
                                >
                                    {view.label}
                                </Text>
                            </Button>
                        )
                    })}
                </div>

                {children}
            </div>

            {notice}
        </div>
    )
}

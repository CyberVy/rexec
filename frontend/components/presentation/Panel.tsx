"use client"

import { X } from "lucide-react"
import { Button } from "../controls/Button"
import { useEscapeKey } from "../hooks"
import { join_classes } from "../utils"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { ReactNode, Ref } from "react"

export type PanelSide = "left" | "right"

export type PanelProps = {
    open: boolean
    on_close?: () => void
    side?: PanelSide
    children?: ReactNode
    z_index?: number
    close_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

function hidden_transform(side: PanelSide): string {
    return side === "left" ? "translateX(-100%)" : "translateX(100%)"
}

/**
 * Edge panel that slides in on translateX. Backdrop click, the close button, and Escape dismiss it.
 */
function Panel({
    open,
    on_close,
    side = "left",
    children,
    z_index = 50,
    close_label = "Close",
    className,
    ref
}: PanelProps) {
    const offscreen = hidden_transform(side)

    useEscapeKey(open, on_close)

    return (
        <Portal>
            <Transition
                show={open}
                enter_from={{ opacity: 0 }}
                enter_to={{ opacity: 1 }}
                exit_from={{ opacity: 1 }}
                exit_to={{ opacity: 0 }}
                duration={250}
                easing="ease-out"
                unmount_on_exit={true}
                style={{ zIndex: z_index }}
                className="fixed inset-0 bg-ui-backdrop backdrop-blur-xs"
            >
                <button
                    type="button"
                    aria-label={close_label}
                    tabIndex={-1}
                    className="block h-full w-full"
                    onClick={open ? on_close : undefined}
                />
            </Transition>

            <Transition
                ref={ref}
                show={open}
                enter_from={{ transform: offscreen }}
                enter_to={{ transform: "translateX(0)" }}
                exit_from={{ transform: "translateX(0)" }}
                exit_to={{ transform: offscreen }}
                duration={250}
                easing="ease-out"
                mount_on_init={false}
                unmount_on_exit={true}
                role="dialog"
                aria-modal="true"
                aria-label="Panel"
                style={{ zIndex: z_index + 1 }}
                className={join_classes(
                    "fixed inset-y-0 flex w-80 max-w-[85vw] flex-col bg-ui-surface text-ui-label shadow-2xl",
                    side === "left" ? "left-0 border-r border-ui-border" : "right-0 border-l border-ui-border",
                    className
                )}
            >
                <div
                    className={join_classes(
                        "flex shrink-0 px-3 pt-[calc(0.75rem+var(--ui-safe-top)+var(--ui-top-clearance))]",
                        side === "left" ? "justify-end" : "justify-start"
                    )}
                >
                    <Button variant="ghost" size="icon" shape="pill" aria-label={close_label} onClick={on_close}>
                        <X size={16} aria-hidden="true" />
                    </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+var(--ui-safe-bottom))]">
                    {children}
                </div>
            </Transition>
        </Portal>
    )
}

export { Panel }

"use client"

import { useEffect, useLayoutEffect, useRef } from "react"
import { X } from "lucide-react"
import { Button } from "../controls/Button"
import { join_classes } from "../utils"
import { Text } from "../views/Text"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { ReactNode, Ref } from "react"

export type ToastPosition = "top" | "bottom"

export type ToastAction = {
    label: ReactNode
    on_click: () => void
}

export type ToastProps = {
    open: boolean
    on_close?: () => void
    message: ReactNode
    action?: ToastAction
    /** Auto-close delay. `null` keeps the toast up until dismiss or the action. */
    duration_ms?: number | null
    position?: ToastPosition
    z_index?: number
    close_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const DEFAULT_DURATION_MS = 3000

/**
 * Timed message surfaced at the top or bottom edge.
 * The dismiss timer lives here. There is no queue and no imperative singleton.
 */
function Toast({
    open,
    on_close,
    message,
    action,
    duration_ms = DEFAULT_DURATION_MS,
    position = "bottom",
    z_index = 50,
    close_label = "Dismiss",
    className,
    ref
}: ToastProps) {
    const on_close_ref = useRef(on_close)
    const at_top = position === "top"
    const hidden_transform = at_top ? "translateY(-100%)" : "translateY(100%)"

    useLayoutEffect(() => {
        on_close_ref.current = on_close
    }, [on_close])

    useEffect(() => {
        if (!open || duration_ms === null) return

        const timer = window.setTimeout(() => on_close_ref.current?.(), duration_ms)
        return () => window.clearTimeout(timer)
    }, [open, duration_ms])

    return (
        <Portal>
            <Transition
                show={open}
                enter_from={{ opacity: 0, transform: hidden_transform }}
                enter_to={{ opacity: 1, transform: "translateY(0)" }}
                exit_from={{ opacity: 1, transform: "translateY(0)" }}
                exit_to={{ opacity: 0, transform: hidden_transform }}
                duration={220}
                easing="ease-out"
                mount_on_init={false}
                unmount_on_exit={true}
                style={{ zIndex: z_index }}
                className={join_classes(
                    "pointer-events-none fixed inset-x-0 flex justify-center px-3",
                    at_top
                        ? "top-0 pt-[calc(0.75rem+var(--ui-safe-top)+var(--ui-top-clearance))]"
                        : "bottom-0 pb-[calc(0.75rem+var(--ui-safe-bottom))]"
                )}
            >
                <div
                    ref={ref}
                    role="status"
                    className={join_classes(
                        "pointer-events-auto flex w-full max-w-sm items-center gap-2.5 rounded-2xl border border-ui-border bg-ui-surface px-3 py-2 text-ui-label shadow-2xl",
                        className
                    )}
                >
                    <Text as="div" variant="callout" className="min-w-0 flex-1">
                        {message}
                    </Text>
                    {action != null && (
                        <Button
                            variant="secondary"
                            size="xs"
                            className="shrink-0"
                            onClick={() => {
                                action.on_click()
                                on_close?.()
                            }}
                        >
                            {action.label}
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="icon"
                        shape="pill"
                        aria-label={close_label}
                        className="shrink-0"
                        onClick={on_close}
                    >
                        <X size={14} aria-hidden="true" />
                    </Button>
                </div>
            </Transition>
        </Portal>
    )
}

export { Toast }

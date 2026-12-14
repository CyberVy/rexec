"use client"

import { useId } from "react"
import { X } from "lucide-react"
import { Button } from "../controls/Button"
import { useEscapeKey } from "../hooks"
import { join_classes } from "../utils"
import { Text } from "../views/Text"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { ReactNode, Ref } from "react"

export type NotificationAction = {
    label: ReactNode
    on_click: () => void
}

export type NotificationProps = {
    open: boolean
    on_close?: () => void
    title: ReactNode
    message?: ReactNode
    icon?: ReactNode
    action?: NotificationAction
    z_index?: number
    close_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const HIDDEN_TRANSFORM = "translateY(-100%)"
const SHOWN_TRANSFORM = "translateY(0)"

/**
 * Top banner with a dismiss control. Backdrop click and Escape close it.
 * It does not swipe away and it is not part of a notification center.
 */
function Notification({
    open,
    on_close,
    title,
    message,
    icon,
    action,
    z_index = 50,
    close_label = "Dismiss",
    className,
    ref
}: NotificationProps) {
    const title_id = useId()

    useEscapeKey(open, on_close)

    return (
        <Portal>
            <Transition
                show={open}
                enter_from={{ opacity: 0 }}
                enter_to={{ opacity: 1 }}
                exit_from={{ opacity: 1 }}
                exit_to={{ opacity: 0 }}
                duration={220}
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
                show={open}
                enter_from={{ opacity: 0, transform: HIDDEN_TRANSFORM }}
                enter_to={{ opacity: 1, transform: SHOWN_TRANSFORM }}
                exit_from={{ opacity: 1, transform: SHOWN_TRANSFORM }}
                exit_to={{ opacity: 0, transform: HIDDEN_TRANSFORM }}
                duration={220}
                easing="ease-out"
                mount_on_init={false}
                unmount_on_exit={true}
                style={{ zIndex: z_index + 1 }}
                className="pointer-events-none fixed inset-x-0 top-0 flex justify-center px-3 pt-[calc(0.75rem+var(--ui-safe-top)+var(--ui-top-clearance))]"
            >
                <div
                    ref={ref}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={title_id}
                    className={join_classes(
                        "pointer-events-auto flex w-full max-w-lg items-start gap-3 rounded-2xl border border-ui-border bg-ui-surface p-3.5 text-ui-label shadow-2xl",
                        className
                    )}
                >
                    {icon != null && (
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-ui-border bg-ui-fill-subtle text-ui-label">
                            {icon}
                        </span>
                    )}
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <Text as="div" id={title_id} variant="headline">
                            {title}
                        </Text>
                        {message != null && (
                            <Text as="div" variant="caption" tone="secondary">
                                {message}
                            </Text>
                        )}
                        {action != null && (
                            <div className="pt-1">
                                <Button variant="secondary" size="xs" onClick={action.on_click}>
                                    {action.label}
                                </Button>
                            </div>
                        )}
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        shape="pill"
                        aria-label={close_label}
                        className="shrink-0"
                        onClick={on_close}
                    >
                        <X size={16} aria-hidden="true" />
                    </Button>
                </div>
            </Transition>
        </Portal>
    )
}

export { Notification }

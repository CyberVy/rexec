"use client"

import { useEffect, useLayoutEffect, useRef } from "react"
import { ios_uikit } from "@/infra"
import { Button } from "../controls/Button"
import { HapticContainer } from "../feedback/HapticContainer"
import { join_classes } from "../utils"
import { Text } from "../views/Text"
import { Modal } from "./Modal"

import type { ReactNode, Ref } from "react"
import type { UIKitAlertAction, UIKitAlertPresentProps, UIKitRect } from "@/infra"

export type ActionSheetAction = {
    key: string
    label: ReactNode
    /** Plain-text label override used by iOS native UIAlertController(.actionSheet) */
    native_label?: string
    description?: ReactNode
    icon?: ReactNode
    badge?: ReactNode
    trailing?: ReactNode
    tone?: "default" | "destructive"
    disabled?: boolean
    close_on_click?: boolean
    on_click?: () => void
}

export type ActionSheetProps = {
    open: boolean
    on_close: () => void
    title?: ReactNode
    message?: ReactNode
    /** Plain-text title override used by iOS native action sheet */
    native_title?: string
    /** Plain-text message override used by iOS native action sheet */
    native_message?: string
    actions: ActionSheetAction[]
    cancel_label?: ReactNode
    /** Plain-text cancel button label override used by iOS native action sheet */
    native_cancel_label?: string
    /** Whether to use native iOS UIAlertController(.actionSheet) when available (defaults to true) */
    native?: boolean
    anchor_rect?: UIKitRect
    close_label?: string
    unmount_on_exit?: boolean
    z_index?: number
    className?: string
    ref?: Ref<HTMLDivElement>
}

const ENTER_FROM = { transform: "translateY(100%)", opacity: 1 }
const ENTER_TO = { transform: "translateY(0)", opacity: 1 }
const EXIT_FROM = { transform: "translateY(0)", opacity: 1 }
const EXIT_TO = { transform: "translateY(100%)", opacity: 1 }

function resolve_native_text(override: string | undefined, node: ReactNode): string | null {
    if (override !== undefined) return override
    if (node == null || typeof node === "boolean") return ""
    if (typeof node === "string") return node
    if (typeof node === "number") return String(node)
    return null
}

/**
 * Bottom action sheet presentation with a grabber handle, optional title/message header,
 * icon/description action rows with haptic feedback, and an optional cancel button.
 * Uses native UIAlertController(.actionSheet) on iOS when available and actions close on click.
 */
function ActionSheet({
    open,
    on_close,
    title,
    message,
    native_title,
    native_message,
    actions,
    cancel_label,
    native_cancel_label,
    native = true,
    anchor_rect,
    close_label,
    unmount_on_exit,
    z_index,
    className,
    ref
}: ActionSheetProps) {
    const plain_title = title != null || native_title !== undefined ? resolve_native_text(native_title, title) : ""
    const plain_message =
        message != null || native_message !== undefined ? resolve_native_text(native_message, message) : ""
    const plain_cancel =
        cancel_label != null || native_cancel_label !== undefined
            ? resolve_native_text(native_cancel_label, cancel_label)
            : ""
    const plain_action_labels = actions.map((action) => resolve_native_text(action.native_label, action.label))
    const has_stay_open_action = actions.some((action) => action.close_on_click === false)

    const use_native =
        native &&
        ios_uikit.modals.supports("action_sheet") &&
        !has_stay_open_action &&
        plain_title !== null &&
        plain_message !== null &&
        plain_cancel !== null &&
        plain_action_labels.every((label) => label !== null)

    const latest_ref = useRef({
        on_close,
        actions,
        anchor_rect,
        plain_title,
        plain_message,
        plain_cancel,
        plain_action_labels
    })

    useLayoutEffect(() => {
        latest_ref.current = {
            on_close,
            actions,
            anchor_rect,
            plain_title,
            plain_message,
            plain_cancel,
            plain_action_labels
        }
    })

    useEffect(() => {
        if (!use_native || !open) return

        let disposed = false
        const snapshot = latest_ref.current

        const native_actions: UIKitAlertAction[] = snapshot.actions.map((action, index) => ({
            key: action.key,
            label: snapshot.plain_action_labels[index] ?? action.key,
            style: action.tone === "destructive" ? "destructive" : "default",
            disabled: Boolean(action.disabled)
        }))

        if (snapshot.plain_cancel) {
            native_actions.push({
                key: "__cancel__",
                label: snapshot.plain_cancel,
                style: "cancel",
                is_cancel_result: true
            })
        }

        const props: UIKitAlertPresentProps = {
            title: snapshot.plain_title || undefined,
            message: snapshot.plain_message || undefined,
            actions: native_actions
        }

        const modal = ios_uikit.modals.open("action_sheet", {
            anchor_rect: snapshot.anchor_rect,
            props
        })
        modal.result
            .then((result) => {
                if (disposed) return
                const current = latest_ref.current
                if (!result?.cancelled && result?.action_key && result.action_key !== "__cancel__") {
                    const matched = current.actions.find((item) => item.key === result.action_key)
                    matched?.on_click?.()
                }
                current.on_close()
            })
            .catch(() => {
                if (disposed) return
                latest_ref.current.on_close()
            })

        return () => {
            disposed = true
            modal.dismiss().catch(() => {})
        }
    }, [open, use_native])

    if (use_native) {
        return null
    }

    const handle_action = (action: ActionSheetAction) => {
        if (action.disabled) return
        if (action.close_on_click !== false) {
            on_close()
        }
        action.on_click?.()
    }

    return (
        <Modal
            ref={ref}
            open={open}
            on_close={on_close}
            close_label={close_label}
            unmount_on_exit={unmount_on_exit}
            z_index={z_index}
            center={false}
            duration={250}
            easing="ease-in-out"
            enter_from={ENTER_FROM}
            enter_to={ENTER_TO}
            exit_from={EXIT_FROM}
            exit_to={EXIT_TO}
            container_class_name="flex flex-col justify-end px-3 sm:px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]"
            className={join_classes(
                "w-full max-w-md max-h-[calc(100dvh-2rem-env(safe-area-inset-bottom))] mx-auto bg-ui-surface-sheet p-4 gap-2",
                className
            )}
        >
            <div className="w-10 h-1 bg-ui-fill-strong rounded-full mx-auto mb-1 shrink-0" />

            {(title != null || message != null) && (
                <div className="shrink-0 border-b border-ui-separator px-2 pb-3 text-center">
                    {title != null && (
                        <Text as="div" variant="body" weight="semibold">
                            {title}
                        </Text>
                    )}
                    {message != null && (
                        <Text as="div" variant="caption" tone="secondary" className="mt-1">
                            {message}
                        </Text>
                    )}
                </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar grid grid-cols-1 gap-1.5">
                {actions.map((action) => {
                    const is_destructive = action.tone === "destructive"

                    return (
                        <button
                            key={action.key}
                            type="button"
                            disabled={action.disabled}
                            onClick={() => handle_action(action)}
                            className={join_classes(
                                "w-full flex items-center gap-3.5 px-4 py-3 rounded-2xl transition-all text-left",
                                action.disabled
                                    ? "cursor-not-allowed opacity-40"
                                    : "cursor-pointer hover:bg-ui-fill-subtle active:scale-98",
                                is_destructive ? "text-ui-destructive" : "text-ui-label"
                            )}
                        >
                            <HapticContainer disabled={action.disabled}>
                                <span className="flex w-full items-center gap-3.5">
                                    {action.icon != null && (
                                        <span
                                            className={join_classes(
                                                "size-9 rounded-xl border flex items-center justify-center shrink-0",
                                                is_destructive
                                                    ? "border-ui-destructive/20 bg-ui-destructive/10"
                                                    : "border-ui-border bg-ui-fill-subtle"
                                            )}
                                        >
                                            {action.icon}
                                        </span>
                                    )}

                                    <span className="flex-1 min-w-0">
                                        <span className="flex items-center gap-2">
                                            <Text variant="body" weight="medium" tone="inherit" truncate>
                                                {action.label}
                                            </Text>
                                            {action.badge}
                                        </span>
                                        {action.description != null && (
                                            <Text as="span" variant="caption" tone="secondary" className="block">
                                                {action.description}
                                            </Text>
                                        )}
                                    </span>

                                    {action.trailing != null && <span className="shrink-0">{action.trailing}</span>}
                                </span>
                            </HapticContainer>
                        </button>
                    )
                })}
            </div>

            {cancel_label != null && (
                <div className="shrink-0 pt-1">
                    <Button
                        variant="secondary"
                        shape="none"
                        className="w-full py-2.5 rounded-2xl text-sm font-medium text-center"
                        onClick={on_close}
                    >
                        {cancel_label}
                    </Button>
                </div>
            )}
        </Modal>
    )
}

export { ActionSheet }

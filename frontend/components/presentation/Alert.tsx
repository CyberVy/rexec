"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ios_uikit } from "@/infra"
import { Button } from "../controls/Button"
import { TextField } from "../controls/TextField"
import { Text } from "../views/Text"
import { Modal } from "./Modal"

import type { ReactNode } from "react"
import type { UIKitAlertAction, UIKitAlertPresentProps } from "@/infra"

export type AlertAction = {
    key: string
    label: ReactNode
    /** Plain-text label override used by iOS native UIAlertController */
    native_label?: string
    primary?: boolean
    tone?: "default" | "destructive"
    is_disabled?: (text: string) => boolean
    on_click?: (text: string) => void
}

export type AlertTextField = {
    placeholder?: string
    initial_value?: string
    clear_label?: string
    clear_icon?: ReactNode
}

export type AlertProps = {
    open: boolean
    on_close: () => void
    title: ReactNode
    message?: ReactNode
    /** Plain-text title override used by iOS native UIAlertController */
    native_title?: string
    /** Plain-text message override used by iOS native UIAlertController */
    native_message?: string
    /** Whether to use native iOS UIAlertController when available (defaults to true) */
    native?: boolean
    text_field?: AlertTextField
    actions: AlertAction[]
    close_label?: string
    unmount_on_exit?: boolean
    z_index?: number
}

function resolve_native_text(override: string | undefined, node: ReactNode): string | null {
    if (override !== undefined) return override
    if (node == null || typeof node === "boolean") return ""
    if (typeof node === "string") return node
    if (typeof node === "number") return String(node)
    return null
}

/**
 * Alert dialog with a title, an optional message, an optional single text field and a row of actions.
 * Uses native UIAlertController on iOS when available and content is plain text, falling back to Modal otherwise.
 */
function Alert({
    open,
    on_close,
    title,
    message,
    native_title,
    native_message,
    native = true,
    text_field,
    actions,
    close_label,
    unmount_on_exit,
    z_index
}: AlertProps) {
    const initial_value = text_field?.initial_value ?? ""
    const [text, set_text] = useState(initial_value)
    const [prev_open, set_prev_open] = useState(open)
    const [prev_initial_value, set_prev_initial_value] = useState(initial_value)

    if (open !== prev_open || initial_value !== prev_initial_value) {
        set_prev_open(open)
        set_prev_initial_value(initial_value)
        if (open) {
            set_text(initial_value)
        }
    }

    const plain_title = resolve_native_text(native_title, title)
    const plain_message =
        message != null || native_message !== undefined ? resolve_native_text(native_message, message) : ""
    const plain_action_labels = actions.map((action) => resolve_native_text(action.native_label, action.label))
    const use_native =
        native &&
        ios_uikit.modals.supports("alert") &&
        plain_title !== null &&
        plain_message !== null &&
        plain_action_labels.every((label) => label !== null)

    const latest_ref = useRef({
        on_close,
        actions,
        initial_value,
        plain_title,
        plain_message,
        plain_action_labels,
        text_field
    })

    useLayoutEffect(() => {
        latest_ref.current = {
            on_close,
            actions,
            initial_value,
            plain_title,
            plain_message,
            plain_action_labels,
            text_field
        }
    })

    useEffect(() => {
        if (!use_native || !open) return

        let disposed = false
        const snapshot = latest_ref.current

        const native_actions: UIKitAlertAction[] = snapshot.actions.map((action, index) => {
            const label = snapshot.plain_action_labels[index] ?? action.key
            const has_text_field = Boolean(snapshot.text_field)
            const disable_when_empty = Boolean(
                has_text_field && action.is_disabled && action.is_disabled("") && !action.is_disabled("x")
            )
            const disabled = !disable_when_empty && Boolean(action.is_disabled?.(snapshot.initial_value))
            const style: UIKitAlertAction["style"] =
                action.tone === "destructive"
                    ? "destructive"
                    : action.key === "cancel" && !action.primary
                      ? "cancel"
                      : "default"

            return {
                key: action.key,
                label,
                style,
                disabled,
                disable_when_empty,
                preferred: Boolean(action.primary)
            }
        })

        const props: UIKitAlertPresentProps = {
            title: snapshot.plain_title ?? undefined,
            message: snapshot.plain_message || undefined,
            actions: native_actions,
            text_fields: snapshot.text_field
                ? [
                      {
                          placeholder: snapshot.text_field.placeholder,
                          initial_value: snapshot.text_field.initial_value ?? ""
                      }
                  ]
                : undefined
        }

        const modal = ios_uikit.modals.open("alert", { props })
        modal.result
            .then((result) => {
                if (disposed) return
                const current = latest_ref.current
                if (!result?.cancelled && result?.action_key) {
                    const matched = current.actions.find((item) => item.key === result.action_key)
                    const submitted_text = result.text_values?.[0] ?? current.initial_value
                    matched?.on_click?.(submitted_text)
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

    const run_action = (action: AlertAction) => {
        action.on_click?.(text)
        on_close()
    }

    const handle_submit = () => {
        const primary_action = actions.find((action) => action.primary)
        if (primary_action && !primary_action.is_disabled?.(text)) {
            run_action(primary_action)
        }
    }

    return (
        <Modal
            open={open}
            on_close={on_close}
            close_label={close_label}
            unmount_on_exit={unmount_on_exit}
            z_index={z_index}
            duration={250}
            easing="ease-in-out"
            enter_from={{ transform: "scale(0)", opacity: 1 }}
            enter_to={{ transform: "scale(1)", opacity: 1 }}
            exit_from={{ transform: "scale(1)", opacity: 1 }}
            exit_to={{ transform: "scale(0)", opacity: 1 }}
            className="w-[85vw] max-w-sm p-4"
        >
            <div className="flex flex-col gap-4">
                <Text as="h3" variant="headline" className="flex items-center gap-2">
                    {title}
                </Text>

                {message && (
                    <Text as="div" variant="body" tone="secondary" className="whitespace-pre-wrap">
                        {message}
                    </Text>
                )}

                {text_field && (
                    <TextField
                        auto_focus={true}
                        placeholder={text_field.placeholder}
                        clear_label={text_field.clear_label}
                        clear_icon={text_field.clear_icon}
                        className="text-sm"
                        value={text}
                        on_change={set_text}
                        on_submit={handle_submit}
                    />
                )}

                <div className="flex justify-end gap-2">
                    {actions.map((action) => (
                        <Button
                            key={action.key}
                            variant={action.primary ? "primary" : "outline"}
                            size="md"
                            disabled={action.is_disabled?.(text)}
                            onClick={() => run_action(action)}
                        >
                            {action.label}
                        </Button>
                    ))}
                </div>
            </div>
        </Modal>
    )
}

export { Alert }

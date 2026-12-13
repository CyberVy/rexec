"use client"

import { useState } from "react"
import { is_ios_device } from "@/infra/device"
import { trigger_non_ios_haptic } from "../feedback/HapticContainer"
import { useMergedRef } from "../hooks"
import { join_classes } from "../utils"

import type { CSSProperties, ReactNode, Ref } from "react"

const DEFAULT_TRACK_COLOR = "var(--ui-fill-strong)"
const DEFAULT_CHECKED_COLOR = "var(--ui-success)"
const IS_IOS_DEVICE = typeof window !== "undefined" && is_ios_device()

function attach_switch_input(node: HTMLInputElement | null) {
    if (IS_IOS_DEVICE && node) {
        node.setAttribute("switch", "")
    }
}

export type SwitchProps = {
    label?: ReactNode
    input_ref?: Ref<HTMLInputElement>
    checked?: boolean
    default_checked?: boolean
    disabled?: boolean
    name?: string
    on_change?: (checked: boolean) => void
    track_color?: string
    checked_color?: string
    className?: string
    ref?: Ref<HTMLLabelElement>
}

function Switch({
    label,
    input_ref,
    checked,
    default_checked,
    disabled,
    name,
    on_change,
    track_color = DEFAULT_TRACK_COLOR,
    checked_color = DEFAULT_CHECKED_COLOR,
    className,
    ref
}: SwitchProps) {
    const is_controlled = checked !== undefined
    const [internal_checked, set_internal_checked] = useState(default_checked ?? false)
    const is_checked = is_controlled ? checked : internal_checked
    const merged_input_ref = useMergedRef(attach_switch_input, input_ref)

    const handle_change = (next_checked: boolean) => {
        if (!is_controlled) {
            set_internal_checked(next_checked)
        }
        on_change?.(next_checked)
        trigger_non_ios_haptic()
    }

    return (
        <label
            ref={ref}
            data-checked={is_checked ? "true" : "false"}
            className={join_classes(
                "inline-flex items-center gap-3",
                disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer",
                className
            )}
        >
            {label}
            <span className="relative h-7.75 w-12.75 shrink-0">
                <input
                    type="checkbox"
                    checked={is_checked}
                    disabled={disabled}
                    name={name}
                    onChange={(event) => handle_change(event.target.checked)}
                    ref={merged_input_ref}
                    className="peer sr-only"
                />
                <span
                    aria-hidden="true"
                    style={
                        {
                            "--switch-background-color": track_color,
                            "--switch-active-color": checked_color,
                            "--switch-active-shadow-color": `color-mix(in srgb, ${checked_color} 35%, transparent)`
                        } as CSSProperties
                    }
                    className={join_classes(
                        "pointer-events-none absolute inset-0 rounded-full border",
                        "transition-all duration-200 ease-out",
                        "peer-focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring),var(--ui-edge-highlight),var(--ui-shadow-drop-sm)]",
                        disabled
                            ? "border-ui-separator bg-ui-fill-subtle shadow-none"
                            : is_checked
                              ? "border-(--switch-active-color) bg-(--switch-active-color) shadow-[inset_0_0_0_1px_var(--switch-active-shadow-color)]"
                              : "border-ui-separator bg-(--switch-background-color) shadow-[var(--ui-edge-sunken),var(--ui-edge-hairline)]"
                    )}
                />
                <span
                    aria-hidden="true"
                    className={join_classes(
                        "pointer-events-none absolute left-0.5 top-0.5 h-6.75 w-6.75 rounded-full bg-ui-label-overlay",
                        "shadow-ui-drop-xs",
                        "transition-transform duration-300 ease-in-out",
                        is_checked ? "translate-x-5" : "translate-x-0"
                    )}
                />
            </span>
        </label>
    )
}

export { Switch }

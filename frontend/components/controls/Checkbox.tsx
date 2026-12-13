"use client"

import { useCallback, useState } from "react"
import { Check, Minus } from "lucide-react"
import { trigger_non_ios_haptic } from "../feedback/HapticContainer"
import { join_classes } from "../utils"

import type { ReactNode, Ref } from "react"

export type CheckboxProps = {
    label?: ReactNode
    checked?: boolean
    default_checked?: boolean
    indeterminate?: boolean
    disabled?: boolean
    name?: string
    on_change?: (checked: boolean) => void
    className?: string
    ref?: Ref<HTMLLabelElement>
}

function Checkbox({
    label,
    checked,
    default_checked,
    indeterminate = false,
    disabled,
    name,
    on_change,
    className,
    ref
}: CheckboxProps) {
    const is_controlled = checked !== undefined
    const [internal_checked, set_internal_checked] = useState(default_checked ?? false)
    const is_checked = is_controlled ? checked : internal_checked
    const is_filled = indeterminate || is_checked

    const bind_indeterminate = useCallback(
        (node: HTMLInputElement | null) => {
            if (node) node.indeterminate = indeterminate
        },
        [indeterminate]
    )

    const handle_change = (next_checked: boolean) => {
        if (!is_controlled) set_internal_checked(next_checked)
        on_change?.(next_checked)
        trigger_non_ios_haptic()
    }

    return (
        <label
            ref={ref}
            className={join_classes(
                "inline-flex items-center gap-2.5",
                disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer",
                className
            )}
        >
            <input
                ref={bind_indeterminate}
                type="checkbox"
                name={name}
                checked={is_checked}
                disabled={disabled}
                onChange={(event) => handle_change(event.target.checked)}
                className="peer sr-only"
            />
            <span
                aria-hidden="true"
                className={join_classes(
                    "pointer-events-none flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors",
                    "peer-focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)]",
                    is_filled
                        ? "border-ui-fill-solid bg-ui-fill-solid text-ui-label-inverse"
                        : "border-ui-border bg-ui-fill-subtle text-transparent"
                )}
            >
                {indeterminate ? (
                    <Minus size={14} strokeWidth={2.5} />
                ) : is_checked ? (
                    <Check size={14} strokeWidth={2.5} />
                ) : null}
            </span>
            {label}
        </label>
    )
}

export { Checkbox }

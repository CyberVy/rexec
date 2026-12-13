"use client"

import { useId, useState } from "react"
import { trigger_non_ios_haptic } from "../feedback/HapticContainer"
import { join_classes } from "../utils"

import type { ReactNode, Ref } from "react"

export type RadioOption = {
    value: string
    label: ReactNode
    disabled?: boolean
}

export type RadioGroupProps = {
    options: RadioOption[]
    value?: string
    default_value?: string
    name?: string
    disabled?: boolean
    on_change?: (value: string) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

function RadioGroup({ options, value, default_value, name, disabled, on_change, className, ref }: RadioGroupProps) {
    const generated_name = useId()
    const group_name = name ?? generated_name
    const is_controlled = value !== undefined
    const [internal_value, set_internal_value] = useState(default_value ?? options[0]?.value ?? "")
    const current_value = is_controlled ? value : internal_value

    const handle_change = (next_value: string) => {
        if (!is_controlled) set_internal_value(next_value)
        on_change?.(next_value)
        trigger_non_ios_haptic()
    }

    return (
        <div ref={ref} role="radiogroup" className={join_classes("flex flex-col gap-2", className)}>
            {options.map((option) => {
                const is_selected = option.value === current_value
                const is_disabled = Boolean(disabled || option.disabled)
                return (
                    <label
                        key={option.value}
                        className={join_classes(
                            "inline-flex items-center gap-2.5",
                            is_disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                        )}
                    >
                        <input
                            type="radio"
                            name={group_name}
                            value={option.value}
                            checked={is_selected}
                            disabled={is_disabled}
                            onChange={() => handle_change(option.value)}
                            className="peer sr-only"
                        />
                        <span
                            aria-hidden="true"
                            className={join_classes(
                                "pointer-events-none flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                                "peer-focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)]",
                                is_selected
                                    ? "border-ui-fill-solid bg-ui-fill-solid"
                                    : "border-ui-border bg-ui-fill-subtle"
                            )}
                        >
                            {is_selected && <span className="size-2 rounded-full bg-ui-label-inverse" />}
                        </span>
                        <span className="text-sm text-ui-label">{option.label}</span>
                    </label>
                )
            })}
        </div>
    )
}

export { RadioGroup }

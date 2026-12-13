"use client"

import { useState } from "react"
import { join_classes } from "../utils"

import type { CSSProperties, Ref } from "react"

export type RangeProps = {
    value?: number
    default_value?: number
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    on_change?: (value: number) => void
    className?: string
    ref?: Ref<HTMLInputElement>
}

const RANGE_STYLE: CSSProperties = { accentColor: "var(--ui-fill-solid)" }

function Range({
    value,
    default_value = 0,
    min = 0,
    max = 100,
    step = 1,
    disabled,
    on_change,
    className,
    ref
}: RangeProps) {
    const is_controlled = value !== undefined
    const [internal_value, set_internal_value] = useState(default_value)
    const current_value = is_controlled ? value : internal_value

    const handle_change = (next_value: number) => {
        if (!is_controlled) set_internal_value(next_value)
        on_change?.(next_value)
    }

    return (
        <input
            ref={ref}
            type="range"
            min={min}
            max={max}
            step={step}
            value={current_value}
            disabled={disabled}
            onChange={(event) => {
                const next_value = event.target.valueAsNumber
                if (Number.isNaN(next_value)) return
                handle_change(next_value)
            }}
            style={RANGE_STYLE}
            className={join_classes(
                "h-6 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-45",
                className
            )}
        />
    )
}

export { Range }

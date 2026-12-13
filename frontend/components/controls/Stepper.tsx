"use client"

import { useState } from "react"
import { Minus, Plus } from "lucide-react"
import { HapticContainer } from "../feedback/HapticContainer"
import { join_classes } from "../utils"

import type { Ref } from "react"

export type StepperProps = {
    value?: number
    default_value?: number
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    on_change?: (value: number) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

function decimal_places(step: number): number {
    const text = step.toString()
    const exponent = text.split("e-")[1]
    if (exponent) return Number(exponent)
    const dot_index = text.indexOf(".")
    return dot_index === -1 ? 0 : text.length - dot_index - 1
}

function move_by_step(value: number, step: number, direction: 1 | -1, min: number, max: number): number {
    const next = Number((value + direction * step).toFixed(decimal_places(step)))
    return Math.min(max, Math.max(min, next))
}

function Stepper({
    value,
    default_value = 0,
    min = 0,
    max = Number.POSITIVE_INFINITY,
    step = 1,
    disabled,
    on_change,
    className,
    ref
}: StepperProps) {
    const is_controlled = value !== undefined
    const [internal_value, set_internal_value] = useState(default_value)
    const current_value = is_controlled ? value : internal_value
    const at_min = current_value <= min
    const at_max = current_value >= max

    const commit = (direction: 1 | -1) => {
        const next_value = move_by_step(current_value, step, direction, min, max)
        if (next_value === current_value) return
        if (!is_controlled) set_internal_value(next_value)
        on_change?.(next_value)
    }

    return (
        <div
            ref={ref}
            className={join_classes(
                "inline-flex items-center rounded-full border border-ui-border bg-ui-fill-subtle p-1",
                disabled && "opacity-45",
                className
            )}
        >
            <button
                type="button"
                aria-label="Decrease"
                disabled={disabled || at_min}
                onClick={() => commit(-1)}
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-ui-label transition-colors hover:bg-ui-fill-hover disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
            >
                <HapticContainer disabled={disabled || at_min}>
                    <Minus size={14} />
                </HapticContainer>
            </button>
            <span className="min-w-8 px-1 text-center text-sm font-medium tabular-nums text-ui-label">
                {current_value}
            </span>
            <button
                type="button"
                aria-label="Increase"
                disabled={disabled || at_max}
                onClick={() => commit(1)}
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-ui-label transition-colors hover:bg-ui-fill-hover disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
            >
                <HapticContainer disabled={disabled || at_max}>
                    <Plus size={14} />
                </HapticContainer>
            </button>
        </div>
    )
}

export { Stepper }

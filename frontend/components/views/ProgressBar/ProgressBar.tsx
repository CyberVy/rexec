"use client"

import { join_classes } from "../../utils"
import styles from "./ProgressBar.module.css"

import type { Ref } from "react"

export type ProgressBarProps = {
    value: number
    max?: number
    indeterminate?: boolean
    aria_label?: string
    track_class_name?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

function clamp_progress(value: number, max: number): { ratio: number; clamped: number } {
    if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return { ratio: 0, clamped: 0 }
    const clamped = Math.min(max, Math.max(0, value))
    return { ratio: clamped / max, clamped }
}

/**
 * Horizontal progress. Determinate fill uses scaleX from the left.
 * Indeterminate ignores value and translates a one-third segment.
 */
function ProgressBar({
    value,
    max = 1,
    indeterminate = false,
    aria_label,
    track_class_name,
    className,
    ref
}: ProgressBarProps) {
    const { ratio, clamped } = clamp_progress(value, max)

    return (
        <div
            ref={ref}
            role="progressbar"
            aria-label={aria_label}
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={indeterminate ? undefined : clamped}
            className={join_classes(
                "relative h-1.5 w-full overflow-hidden rounded-full",
                track_class_name ?? "bg-ui-fill-strong",
                className
            )}
        >
            <div
                className={join_classes(
                    "absolute inset-y-0 left-0 bg-ui-fill-solid",
                    indeterminate ? join_classes(styles["indeterminate-motion"], "w-1/3") : "w-full origin-left"
                )}
                style={indeterminate ? undefined : { transform: `scaleX(${ratio})` }}
            />
        </div>
    )
}

export { ProgressBar }

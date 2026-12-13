"use client"

import { join_classes } from "../utils"

import type { ReactNode, Ref } from "react"

export type GaugeProps = {
    value: number
    max?: number
    size?: number
    label?: ReactNode
    aria_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const GAUGE_CENTER = 18
const GAUGE_RADIUS = 15

function clamp_progress(value: number, max: number): { ratio: number; clamped: number } {
    if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return { ratio: 0, clamped: 0 }
    const clamped = Math.min(max, Math.max(0, value))
    return { ratio: clamped / max, clamped }
}

/** Circular meter. The arc is a currentColor stroke; the center slot holds label. */
function Gauge({ value, max = 1, size, label, aria_label, className, ref }: GaugeProps) {
    const { ratio, clamped } = clamp_progress(value, max)

    return (
        <div
            ref={ref}
            role="meter"
            aria-label={aria_label}
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={clamped}
            style={size == null ? undefined : { width: size, height: size }}
            className={join_classes(
                "relative inline-flex shrink-0 items-center justify-center text-ui-label",
                size == null && "size-24",
                className
            )}
        >
            <svg viewBox="0 0 36 36" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
                <circle
                    cx={GAUGE_CENTER}
                    cy={GAUGE_CENTER}
                    r={GAUGE_RADIUS}
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity={0.16}
                    strokeWidth="3"
                />
                {ratio > 0 && (
                    <g transform={`rotate(-90 ${GAUGE_CENTER} ${GAUGE_CENTER})`}>
                        <circle
                            cx={GAUGE_CENTER}
                            cy={GAUGE_CENTER}
                            r={GAUGE_RADIUS}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3"
                            strokeLinecap={ratio >= 1 ? "butt" : "round"}
                            pathLength="1"
                            strokeDasharray="1 1"
                            strokeDashoffset={1 - ratio}
                        />
                    </g>
                )}
            </svg>
            {label != null && (
                <div className="absolute inset-[20%] flex items-center justify-center text-center text-xs leading-none font-medium">
                    {label}
                </div>
            )}
        </div>
    )
}

export { Gauge }

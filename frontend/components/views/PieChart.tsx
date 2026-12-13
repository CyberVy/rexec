"use client"

import { join_classes } from "../utils"
import { Text } from "./Text"

import type { ReactNode, Ref } from "react"

export type PieChartSlice = {
    key: string
    value: number
    label: ReactNode
}

export type PieChartProps = {
    slices: PieChartSlice[]
    size?: number
    aria_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const SLICE_OPACITY = [0.9, 0.55, 0.3, 0.15]
const CENTER = 16
const RADIUS = 15
const START_ANGLE = -Math.PI / 2
const TAU = Math.PI * 2

type DrawnSlice = {
    key: string
    label: ReactNode
    opacity: number
    path: string | null
}

function coord(value: number): string {
    return value.toFixed(3)
}

function wedge_path(start: number, end: number): string {
    const x1 = CENTER + RADIUS * Math.cos(start)
    const y1 = CENTER + RADIUS * Math.sin(start)
    const x2 = CENTER + RADIUS * Math.cos(end)
    const y2 = CENTER + RADIUS * Math.sin(end)
    const large = end - start > Math.PI ? 1 : 0
    return `M ${CENTER} ${CENTER} L ${coord(x1)} ${coord(y1)} A ${RADIUS} ${RADIUS} 0 ${large} 1 ${coord(x2)} ${coord(y2)} Z`
}

function drawn_slices(slices: PieChartSlice[]): DrawnSlice[] {
    const visible = slices.filter((slice) => Number.isFinite(slice.value) && slice.value > 0)
    const total = visible.reduce((sum, slice) => sum + slice.value, 0)
    if (total <= 0) return []

    if (visible.length === 1) {
        return [
            {
                key: visible[0].key,
                label: visible[0].label,
                opacity: SLICE_OPACITY[0],
                path: null
            }
        ]
    }

    let cursor = START_ANGLE
    return visible.map((slice, index) => {
        const sweep = (slice.value / total) * TAU
        const end = index === visible.length - 1 ? START_ANGLE + TAU : cursor + sweep
        const path = wedge_path(cursor, end)
        cursor = end
        return {
            key: slice.key,
            label: slice.label,
            opacity: SLICE_OPACITY[index % SLICE_OPACITY.length],
            path
        }
    })
}

/** Slices share currentColor and cycle opacity. Values that are not positive are omitted. */
function PieChart({ slices, size = 128, aria_label, className, ref }: PieChartProps) {
    const drawn = drawn_slices(slices)

    return (
        <div
            ref={ref}
            className={join_classes("inline-flex max-w-full flex-wrap items-center gap-4 text-ui-label", className)}
        >
            <svg
                width={size}
                height={size}
                viewBox="0 0 32 32"
                role="img"
                aria-label={aria_label ?? (drawn.length === 0 ? "Empty pie chart" : "Pie chart")}
                className="shrink-0"
            >
                {drawn.length === 0 && (
                    <circle
                        cx={CENTER}
                        cy={CENTER}
                        r={RADIUS}
                        fill="none"
                        stroke="currentColor"
                        strokeOpacity={0.2}
                        strokeWidth={1}
                    />
                )}
                {drawn.map((slice) =>
                    slice.path == null ? (
                        <circle
                            key={slice.key}
                            cx={CENTER}
                            cy={CENTER}
                            r={RADIUS}
                            fill="currentColor"
                            fillOpacity={slice.opacity}
                        />
                    ) : (
                        <path key={slice.key} d={slice.path} fill="currentColor" fillOpacity={slice.opacity} />
                    )
                )}
            </svg>
            {drawn.length > 0 && (
                <ul className="flex min-w-0 flex-col gap-1.5">
                    {drawn.map((slice) => (
                        <li key={slice.key} className="flex min-w-0 items-center gap-2">
                            <span
                                aria-hidden="true"
                                className="size-2.5 shrink-0 rounded-sm"
                                style={{ backgroundColor: "currentColor", opacity: slice.opacity }}
                            />
                            <Text as="span" variant="caption" truncate>
                                {slice.label}
                            </Text>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

export { PieChart }

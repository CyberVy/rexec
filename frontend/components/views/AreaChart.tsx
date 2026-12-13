"use client"

import { join_classes } from "../utils"
import { Text } from "./Text"

import type { Ref } from "react"

export type AreaChartProps = {
    values: number[]
    labels?: string[]
    aria_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const VIEW_WIDTH = 100
const VIEW_HEIGHT = 100
const PLOT_TOP = 4
const PLOT_BOTTOM = 96

function finite_value(value: number): number {
    return Number.isFinite(value) ? value : 0
}

function point_x(index: number, count: number): number {
    if (count <= 1) return VIEW_WIDTH / 2
    return (index / (count - 1)) * VIEW_WIDTH
}

function point_y(value: number, peak: number): number {
    if (!(peak > 0)) return PLOT_BOTTOM
    const ratio = Math.min(1, Math.max(0, value) / peak)
    return PLOT_BOTTOM - ratio * (PLOT_BOTTOM - PLOT_TOP)
}

function coord(value: number): string {
    return value.toFixed(2)
}

function area_paths(values: number[]): { fill: string; stroke: string } | null {
    if (values.length === 0) return null

    const series = values.map(finite_value)
    let peak = 0
    for (const value of series) {
        if (value > peak) peak = value
    }

    const commands = series.map((value, index) => {
        const command = index === 0 ? "M" : "L"
        return `${command} ${coord(point_x(index, series.length))} ${coord(point_y(value, peak))}`
    })
    const stroke = commands.join(" ")
    const first_x = coord(point_x(0, series.length))
    const last_x = coord(point_x(series.length - 1, series.length))
    const bottom = coord(PLOT_BOTTOM)
    return { fill: `${stroke} L ${last_x} ${bottom} L ${first_x} ${bottom} Z`, stroke }
}

/** One currentColor area. An empty series draws the axes and does not throw. */
function AreaChart({ values, labels, aria_label, className, ref }: AreaChartProps) {
    const paths = area_paths(values)
    const show_labels = values.length > 0 && labels != null && labels.length > 0

    return (
        <div ref={ref} className={join_classes("flex w-full min-w-0 flex-col gap-2 text-ui-label", className)}>
            <svg
                viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
                preserveAspectRatio="none"
                role="img"
                aria-label={aria_label ?? (values.length === 0 ? "Empty area chart" : "Area chart")}
                className="block h-36 w-full"
            >
                {paths && <path d={paths.fill} fill="currentColor" fillOpacity={0.2} stroke="none" />}
                {paths && (
                    <path
                        d={paths.stroke}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                    />
                )}
                <line
                    x1="0"
                    y1={PLOT_BOTTOM}
                    x2={VIEW_WIDTH}
                    y2={PLOT_BOTTOM}
                    stroke="currentColor"
                    strokeOpacity={0.28}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                />
                <line
                    x1="0"
                    y1={PLOT_TOP}
                    x2="0"
                    y2={PLOT_BOTTOM}
                    stroke="currentColor"
                    strokeOpacity={0.28}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                />
            </svg>
            {show_labels && (
                <div
                    className="grid w-full min-w-0"
                    style={{ gridTemplateColumns: `repeat(${values.length}, minmax(0, 1fr))` }}
                >
                    {values.map((_, index) => (
                        <Text
                            key={labels[index] ? `${labels[index]}-${index}` : `label-${index}`}
                            as="div"
                            variant="footnote"
                            tone="tertiary"
                            align="center"
                            truncate
                        >
                            {labels[index] ?? ""}
                        </Text>
                    ))}
                </div>
            )}
        </div>
    )
}

export { AreaChart }

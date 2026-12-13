"use client"

import { useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { join_classes } from "../utils"
import { Text } from "../views/Text"
import { Button } from "./Button"

import type { Ref } from "react"

export type CalendarProps = {
    value?: string | null
    default_value?: string | null
    min?: string
    max?: string
    on_change?: (iso_date: string) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

type CalendarMonth = {
    year: number
    month: number
}

const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
] as const

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const

function days_in_month(year: number, month: number): number {
    return new Date(year, month, 0).getDate()
}

function format_iso(year: number, month: number, day: number): string {
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

function parse_iso(iso: string): { year: number; month: number; day: number } | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
    if (!match) return null
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    if (month < 1 || month > 12) return null
    if (day < 1 || day > days_in_month(year, month)) return null
    return { year, month, day }
}

function month_from_iso(iso: string | null | undefined): CalendarMonth | null {
    if (!iso) return null
    const parsed = parse_iso(iso)
    if (!parsed) return null
    return { year: parsed.year, month: parsed.month }
}

function today_month(): CalendarMonth {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1 }
}

function today_iso(): string {
    const now = new Date()
    return format_iso(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

function monday_offset(year: number, month: number): number {
    return (new Date(year, month - 1, 1).getDay() + 6) % 7
}

function shift_month(year: number, month: number, delta: -1 | 1): CalendarMonth {
    const cursor = new Date(year, month - 1 + delta, 1)
    return { year: cursor.getFullYear(), month: cursor.getMonth() + 1 }
}

function bound_iso(value?: string): string | undefined {
    if (!value || !parse_iso(value)) return undefined
    return value
}

function is_out_of_range(iso: string, min_iso?: string, max_iso?: string): boolean {
    if (min_iso !== undefined && iso < min_iso) return true
    if (max_iso !== undefined && iso > max_iso) return true
    return false
}

type CalendarCell = {
    day: number
    iso: string
}

function month_cells(year: number, month: number): (CalendarCell | null)[] {
    const cells: (CalendarCell | null)[] = []
    const leading = monday_offset(year, month)
    for (let index = 0; index < leading; index += 1) cells.push(null)
    const count = days_in_month(year, month)
    for (let day = 1; day <= count; day += 1) cells.push({ day, iso: format_iso(year, month, day) })
    return cells
}

/**
 * Single-day month calendar. Week starts Monday.
 * value is a local YYYY-MM-DD string, built from the year, month, and day — never Date.toISOString().
 */
function Calendar({ value, default_value, min, max, on_change, className, ref }: CalendarProps) {
    const is_controlled = value !== undefined
    const [internal_value, set_internal_value] = useState<string | null>(default_value ?? null)
    const current_value = is_controlled ? value : internal_value
    const [visible, set_visible] = useState<CalendarMonth>(
        () => month_from_iso(value !== undefined ? value : default_value) ?? today_month()
    )
    const [seen_value, set_seen_value] = useState(value)
    if (value !== seen_value) {
        set_seen_value(value)
        const next_month = month_from_iso(value)
        if (next_month && (next_month.year !== visible.year || next_month.month !== visible.month)) {
            set_visible(next_month)
        }
    }

    const min_iso = bound_iso(min)
    const max_iso = bound_iso(max)
    const today = today_iso()
    const cells = month_cells(visible.year, visible.month)

    const choose = (iso: string) => {
        if (is_out_of_range(iso, min_iso, max_iso)) return
        if (iso === current_value) return
        if (!is_controlled) set_internal_value(iso)
        on_change?.(iso)
    }

    return (
        <div
            ref={ref}
            className={join_classes("w-full max-w-80 rounded-2xl border border-ui-border bg-ui-surface p-3", className)}
        >
            <div className="mb-2 flex items-center gap-1">
                <Button
                    variant="ghost"
                    size="icon"
                    shape="pill"
                    aria-label="Previous month"
                    onClick={() => set_visible((current) => shift_month(current.year, current.month, -1))}
                    className="shrink-0"
                >
                    <ChevronLeft size={16} />
                </Button>
                <Text as="div" variant="body" weight="medium" align="center" className="min-w-0 flex-1 tabular-nums">
                    {MONTH_NAMES[visible.month - 1]} {visible.year}
                </Text>
                <Button
                    variant="ghost"
                    size="icon"
                    shape="pill"
                    aria-label="Next month"
                    onClick={() => set_visible((current) => shift_month(current.year, current.month, 1))}
                    className="shrink-0"
                >
                    <ChevronRight size={16} />
                </Button>
            </div>
            <div className="grid grid-cols-7">
                {WEEKDAY_LABELS.map((label) => (
                    <Text
                        key={label}
                        as="div"
                        variant="overline"
                        tone="tertiary"
                        align="center"
                        className="flex h-7 items-center justify-center"
                    >
                        {label}
                    </Text>
                ))}
                {cells.map((cell, index) => {
                    if (!cell) return <span key={`empty-${index}`} className="size-9" />
                    const selected = cell.iso === current_value
                    const out_of_range = is_out_of_range(cell.iso, min_iso, max_iso)
                    const is_today = cell.iso === today
                    return (
                        <button
                            key={cell.iso}
                            type="button"
                            aria-label={cell.iso}
                            aria-pressed={selected}
                            aria-current={is_today ? "date" : undefined}
                            disabled={out_of_range}
                            onClick={() => choose(cell.iso)}
                            className={join_classes(
                                "mx-auto flex size-9 cursor-pointer items-center justify-center rounded-full text-sm tabular-nums",
                                "focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)] disabled:cursor-not-allowed",
                                selected
                                    ? "bg-ui-fill-solid font-medium text-ui-label-inverse"
                                    : "text-ui-label enabled:hover:bg-ui-fill-hover",
                                !selected && is_today && "font-semibold",
                                out_of_range && !selected && "text-ui-label-tertiary"
                            )}
                        >
                            {cell.day}
                        </button>
                    )
                })}
            </div>
        </div>
    )
}

export { Calendar }

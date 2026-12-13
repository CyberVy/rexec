"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useMergedRef } from "../hooks"
import { join_classes } from "../utils"

import type { Ref } from "react"

export type PickerColumn = {
    key: string
    values: readonly string[]
}

export type PickerValue = Record<string, string>

export type PickerProps = {
    columns: readonly PickerColumn[]
    value?: PickerValue
    default_value?: PickerValue
    on_change?: (value: PickerValue) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

const ITEM_HEIGHT = 36
const VISIBLE_ROWS = 5
const SIDE_SPACER = ITEM_HEIGHT * Math.floor(VISIBLE_ROWS / 2)
const SETTLE_MS = 80

function picker_value(columns: readonly PickerColumn[], source?: PickerValue): PickerValue {
    const next: PickerValue = {}
    for (const column of columns) {
        const requested = source?.[column.key]
        next[column.key] = requested != null && column.values.includes(requested) ? requested : (column.values[0] ?? "")
    }
    return next
}

function item_index(column: PickerColumn, selected: string): number {
    const index = column.values.indexOf(selected)
    return index === -1 ? 0 : index
}

function scroll_index(scroll_top: number, count: number): number {
    if (count <= 0) return 0
    return Math.min(count - 1, Math.max(0, Math.round(scroll_top / ITEM_HEIGHT)))
}

function same_picker_value(left: PickerValue, right: PickerValue, columns: readonly PickerColumn[]): boolean {
    return columns.every((column) => left[column.key] === right[column.key])
}

function highlight_for(columns: readonly PickerColumn[], selected: PickerValue): Record<string, number> {
    const next: Record<string, number> = {}
    for (const column of columns) next[column.key] = item_index(column, selected[column.key] ?? "")
    return next
}

function same_highlight(
    left: Record<string, number>,
    right: Record<string, number>,
    columns: readonly PickerColumn[]
): boolean {
    return columns.every((column) => left[column.key] === right[column.key])
}

type PickerColumnViewProps = {
    column: PickerColumn
    column_index: number
    highlighted_index: number
    on_scroll: () => void
    on_scroll_end: () => void
    on_move: (key: string, next_index: number) => void
    register: (key: string, node: HTMLDivElement | null) => void
}

function PickerColumnView({
    column,
    column_index,
    highlighted_index,
    on_scroll,
    on_scroll_end,
    on_move,
    register
}: PickerColumnViewProps) {
    const set_column_ref = useCallback(
        (node: HTMLDivElement | null) => {
            register(column.key, node)
        },
        [column.key, register]
    )

    return (
        <div
            ref={set_column_ref}
            role="listbox"
            aria-label={column.key}
            aria-orientation="vertical"
            tabIndex={0}
            onScroll={on_scroll}
            onScrollEnd={on_scroll_end}
            onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
                event.preventDefault()
                const el = event.currentTarget
                if (column.values.length === 0) return
                const delta = event.key === "ArrowDown" ? 1 : -1
                const next_index = Math.min(
                    column.values.length - 1,
                    Math.max(0, scroll_index(el.scrollTop, column.values.length) + delta)
                )
                on_move(column.key, next_index)
            }}
            className={join_classes(
                "no-scrollbar min-w-0 flex-1 snap-y snap-mandatory touch-pan-y overflow-y-auto overscroll-y-contain focus-visible:shadow-[inset_0_0_0_2px_var(--ui-focus-ring)] focus-visible:outline-none",
                column_index > 0 && "border-l border-ui-separator"
            )}
            style={{ height: ITEM_HEIGHT * VISIBLE_ROWS }}
        >
            <div aria-hidden="true" style={{ height: SIDE_SPACER }} />
            {column.values.map((item, option_index) => {
                const selected = highlighted_index === option_index
                return (
                    <div
                        key={option_index}
                        role="option"
                        aria-selected={selected}
                        onClick={() => on_move(column.key, option_index)}
                        className={join_classes(
                            "flex snap-center cursor-pointer items-center justify-center px-2 text-sm tabular-nums",
                            selected ? "font-medium text-ui-label" : "text-ui-label-tertiary"
                        )}
                        style={{ height: ITEM_HEIGHT }}
                    >
                        {item}
                    </div>
                )
            })}
            <div aria-hidden="true" style={{ height: SIDE_SPACER }} />
        </div>
    )
}

/**
 * Multi-column scroll wheel. Each column snaps to one item.
 * on_change runs after scrolling settles, not on every scroll frame.
 * A value pushed in from the parent scrolls the columns; a value this wheel just emitted does not.
 */
function Picker({ columns, value, default_value, on_change, className, ref }: PickerProps) {
    const is_controlled = value !== undefined
    const [internal_value, set_internal_value] = useState(() => picker_value(columns, default_value))
    const current_value = picker_value(columns, is_controlled ? value : internal_value)

    const column_els = useRef(new Map<string, HTMLDivElement>())
    const settle_timer = useRef<number | null>(null)
    const frame_id = useRef<number | null>(null)
    const ignore_scroll_ref = useRef(false)
    const pending_local_ref = useRef<PickerValue | null>(null)
    const on_change_ref = useRef(on_change)
    const columns_ref = useRef(columns)
    const current_value_ref = useRef(current_value)
    const is_controlled_ref = useRef(is_controlled)

    const [highlight, set_highlight] = useState(() => highlight_for(columns, current_value))

    useLayoutEffect(() => {
        on_change_ref.current = on_change
        columns_ref.current = columns
        current_value_ref.current = current_value
        is_controlled_ref.current = is_controlled
    })

    const clear_settle = () => {
        if (settle_timer.current != null) {
            window.clearTimeout(settle_timer.current)
            settle_timer.current = null
        }
    }

    const with_ignored_scroll = (fn: () => void) => {
        ignore_scroll_ref.current = true
        try {
            fn()
        } finally {
            ignore_scroll_ref.current = false
        }
    }

    const publish_highlight_from_scroll = () => {
        const cols = columns_ref.current
        set_highlight((prev) => {
            let changed = false
            const next: Record<string, number> = { ...prev }
            cols.forEach((column) => {
                const el = column_els.current.get(column.key)
                const item = el ? scroll_index(el.scrollTop, column.values.length) : 0
                if (next[column.key] !== item) {
                    next[column.key] = item
                    changed = true
                }
            })
            return changed ? next : prev
        })
    }

    const commit = () => {
        const cols = columns_ref.current
        const next: PickerValue = {}
        with_ignored_scroll(() =>
            cols.forEach((column) => {
                const el = column_els.current.get(column.key)
                const count = column.values.length
                if (!el || count === 0) {
                    next[column.key] = column.values[0] ?? ""
                    return
                }
                const settled = scroll_index(el.scrollTop, count)
                const top = settled * ITEM_HEIGHT
                if (Math.abs(el.scrollTop - top) > 1) el.scrollTo({ top, behavior: "auto" })
                next[column.key] = column.values[settled] ?? ""
            })
        )
        set_highlight((prev) => {
            const settled = highlight_for(cols, next)
            return same_highlight(prev, settled, cols) ? prev : settled
        })
        if (same_picker_value(next, current_value_ref.current, cols)) return
        pending_local_ref.current = next
        if (!is_controlled_ref.current) set_internal_value(next)
        on_change_ref.current?.(next)
    }

    const schedule_settle = () => {
        clear_settle()
        settle_timer.current = window.setTimeout(() => {
            settle_timer.current = null
            commit()
        }, SETTLE_MS)
    }

    const handle_scroll = () => {
        if (ignore_scroll_ref.current) return
        if (frame_id.current == null) {
            frame_id.current = window.requestAnimationFrame(() => {
                frame_id.current = null
                publish_highlight_from_scroll()
            })
        }
        schedule_settle()
    }

    const handle_scroll_end = () => {
        if (ignore_scroll_ref.current) return
        clear_settle()
        commit()
    }

    const alignment_key = columns
        .map((column) => `${column.key}:${current_value[column.key] ?? ""}:${column.values.join("\u0001")}`)
        .join("\u0002")

    useLayoutEffect(() => {
        clear_settle()
        const cols = columns_ref.current
        const selected = current_value_ref.current
        const pending = pending_local_ref.current
        if (pending && same_picker_value(pending, selected, cols)) {
            pending_local_ref.current = null
            return
        }
        pending_local_ref.current = null

        with_ignored_scroll(() => {
            cols.forEach((column) => {
                const el = column_els.current.get(column.key)
                if (!el || column.values.length === 0) return
                const top = item_index(column, selected[column.key] ?? "") * ITEM_HEIGHT
                if (Math.abs(el.scrollTop - top) > 1) el.scrollTo({ top, behavior: "auto" })
            })
        })
        set_highlight((prev) => {
            const next = highlight_for(cols, selected)
            return same_highlight(prev, next, cols) ? prev : next
        })
    }, [alignment_key])

    useEffect(() => {
        return () => {
            clear_settle()
            if (frame_id.current != null) window.cancelAnimationFrame(frame_id.current)
        }
    }, [])

    const bind_root = useCallback((node: HTMLDivElement | null) => {
        if (!node) return
        const stop = (event: TouchEvent) => {
            event.stopPropagation()
        }
        node.addEventListener("touchstart", stop, { passive: true })
        node.addEventListener("touchmove", stop, { passive: true })
        return () => {
            node.removeEventListener("touchstart", stop)
            node.removeEventListener("touchmove", stop)
        }
    }, [])

    const set_root_ref = useMergedRef(ref, bind_root)

    const register_column = useCallback((key: string, node: HTMLDivElement | null) => {
        if (node) column_els.current.set(key, node)
        else column_els.current.delete(key)
    }, [])

    const scroll_column_to = (key: string, next_index: number) => {
        const el = column_els.current.get(key)
        if (!el) return
        el.scrollTo({ top: next_index * ITEM_HEIGHT, behavior: "auto" })
        schedule_settle()
    }

    return (
        <div
            ref={set_root_ref}
            className={join_classes(
                "relative w-full overflow-hidden rounded-2xl border border-ui-border bg-ui-surface p-1",
                className
            )}
        >
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-1 top-1/2 z-0 -translate-y-1/2 rounded-lg border border-ui-border bg-ui-fill-subtle"
                style={{ height: ITEM_HEIGHT }}
            />
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-20 h-10 bg-gradient-to-b from-ui-surface to-transparent"
            />
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-10 bg-gradient-to-t from-ui-surface to-transparent"
            />
            <div className="relative z-10 flex">
                {columns.map((column, column_index) => (
                    <PickerColumnView
                        key={column.key}
                        column={column}
                        column_index={column_index}
                        highlighted_index={highlight[column.key] ?? 0}
                        on_scroll={handle_scroll}
                        on_scroll_end={handle_scroll_end}
                        on_move={scroll_column_to}
                        register={register_column}
                    />
                ))}
            </div>
        </div>
    )
}

export { Picker }

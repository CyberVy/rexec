"use client"

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react"
import type { Key, ReactNode, Ref, RefObject } from "react"
import { is_element_hidden, join_classes } from "../utils"

export type VirtualGridAlign = "start" | "center" | "end" | "nearest"

export type VirtualGridScrollOptions = {
    align?: VirtualGridAlign
    behavior?: ScrollBehavior
    offset?: number
}

export type VirtualGridHandle = {
    scroll_to_index: (index: number, options?: VirtualGridScrollOptions) => void
}

export type VirtualGridProps<T> = {
    items: readonly T[]
    get_item_key: (item: T, index: number) => Key
    render_item: (item: T, index: number) => ReactNode
    /**
     * External scroll container element or ref; defaults to `window` (`null`).
     * VirtualGrid never creates its own scrollable overflow container.
     */
    scroll_root?: Element | RefObject<Element | null> | null
    /** Outer flow container class (padding, max-width, margins, etc.). */
    className?: string
    /** Inner CSS Grid class (grid-cols-*, gap-*, divide-y, items-stretch, etc.). */
    grid_class_name?: string
    /** Wrapper class for each rendered cell (always includes `min-w-0`). */
    item_class_name?: string
    /** Initial row height estimate (px) used before the first rendered cell is measured. */
    estimate_row_height?: number
    /** Extra vertical overscan buffer above and below the viewport (px). */
    overscan_px?: number
    ref?: Ref<VirtualGridHandle>
}

type GridMetrics = {
    columns: number
    row_height: number
    row_gap: number
}

type VisibleRowRange = {
    start_row: number
    end_row: number
}

const DEFAULT_ESTIMATE_ROW_HEIGHT = 120
const MIN_AUTO_OVERSCAN_PX = 400
const AUTO_OVERSCAN_VIEWPORT_RATIO = 0.75
const METRIC_EPSILON = 0.25

function is_ref_object<T>(value: unknown): value is RefObject<T> {
    return Boolean(value && typeof value === "object" && "current" in value)
}

function parse_column_count(grid_template_columns: string): number {
    const trimmed = grid_template_columns.trim()
    if (!trimmed || trimmed === "none") return 1

    let count = 0
    let depth = 0
    let in_token = false

    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i]
        if (ch === "(") {
            depth += 1
            in_token = true
        } else if (ch === ")") {
            if (depth > 0) depth -= 1
        } else if (ch === " " || ch === "\t") {
            if (depth === 0 && in_token) {
                count += 1
                in_token = false
            }
        } else {
            in_token = true
        }
    }

    if (in_token) count += 1
    return Math.max(1, count)
}

function compute_row_count(item_count: number, columns: number): number {
    if (item_count <= 0) return 0
    return Math.ceil(item_count / Math.max(1, columns))
}

function compute_visible_range(
    track_el: HTMLElement,
    scroll_element: Element | null,
    item_count: number,
    metrics: GridMetrics,
    overscan_px?: number
): VisibleRowRange {
    const row_count = compute_row_count(item_count, metrics.columns)
    if (row_count === 0) {
        return { start_row: 0, end_row: -1 }
    }

    const row_stride = Math.max(1, metrics.row_height + metrics.row_gap)
    const track_rect = track_el.getBoundingClientRect()

    let viewport_height: number
    let visible_top: number

    if (scroll_element) {
        const scroll_rect = scroll_element.getBoundingClientRect()
        viewport_height = scroll_element.clientHeight
        visible_top = scroll_rect.top - track_rect.top
    } else {
        viewport_height = window.innerHeight
        visible_top = -track_rect.top
    }

    const resolved_overscan =
        overscan_px !== undefined
            ? Math.max(0, overscan_px)
            : Math.max(MIN_AUTO_OVERSCAN_PX, Math.round(viewport_height * AUTO_OVERSCAN_VIEWPORT_RATIO))

    const window_top = visible_top - resolved_overscan
    const window_bottom = visible_top + viewport_height + resolved_overscan

    const raw_start_row = Math.floor(window_top / row_stride)
    const raw_end_row = Math.floor(window_bottom / row_stride)

    const start_row = Math.max(0, Math.min(row_count - 1, raw_start_row))
    const end_row = Math.max(start_row, Math.min(row_count - 1, raw_end_row))

    return { start_row, end_row }
}

function read_grid_metrics(grid_el: HTMLElement, fallback: GridMetrics): GridMetrics {
    const style = getComputedStyle(grid_el)
    const columns = parse_column_count(style.gridTemplateColumns)
    const parsed_row_gap = Number.parseFloat(style.rowGap)
    const row_gap = Number.isFinite(parsed_row_gap) && parsed_row_gap >= 0 ? parsed_row_gap : 0

    let row_height = fallback.row_height
    const children = grid_el.children
    if (children.length > 0) {
        // Prefer the first cell of the second rendered row when available so `:first-child`
        // rules (such as `divide-y` adding border-top to subsequent rows) are reflected accurately.
        const sample_cell = (children.length > columns ? children[columns] : children[0]) as HTMLElement
        const measured_height = sample_cell.getBoundingClientRect().height
        if (measured_height > 0) {
            row_height = measured_height
        }
    }

    return { columns, row_height, row_gap }
}

function are_metrics_equal(a: GridMetrics, b: GridMetrics): boolean {
    return (
        a.columns === b.columns &&
        Math.abs(a.row_height - b.row_height) <= METRIC_EPSILON &&
        Math.abs(a.row_gap - b.row_gap) <= METRIC_EPSILON
    )
}

function VirtualGrid<T>({
    items,
    get_item_key,
    render_item,
    scroll_root = null,
    className,
    grid_class_name,
    item_class_name,
    estimate_row_height = DEFAULT_ESTIMATE_ROW_HEIGHT,
    overscan_px,
    ref
}: VirtualGridProps<T>) {
    const safe_estimate_height = Math.max(1, estimate_row_height)

    const [metrics, set_metrics] = useState<GridMetrics>(() => ({
        columns: 1,
        row_height: safe_estimate_height,
        row_gap: 0
    }))

    const [range, set_range] = useState<VisibleRowRange>(() => ({
        start_row: 0,
        end_row: items.length > 0 ? Math.min(items.length - 1, 11) : -1
    }))

    const track_ref = useRef<HTMLDivElement>(null)
    const grid_ref = useRef<HTMLDivElement>(null)
    const metrics_ref = useRef<GridMetrics>(metrics)
    const item_count_ref = useRef<number>(items.length)
    const overscan_ref = useRef<number | undefined>(overscan_px)
    const scroll_root_ref = useRef<Element | RefObject<Element | null> | null>(scroll_root)
    const last_track_width_ref = useRef<number>(0)
    const was_hidden_ref = useRef<boolean>(false)
    const raf_id_ref = useRef<number | null>(null)

    useLayoutEffect(() => {
        metrics_ref.current = metrics
    }, [metrics])

    useLayoutEffect(() => {
        item_count_ref.current = items.length
        overscan_ref.current = overscan_px
        scroll_root_ref.current = scroll_root
    }, [items.length, overscan_px, scroll_root])

    const resolve_scroll_root = useCallback((): { valid: boolean; element: Element | null } => {
        const root_prop = scroll_root_ref.current
        if (is_ref_object<Element | null>(root_prop)) {
            return { valid: root_prop.current !== null, element: root_prop.current }
        }
        return { valid: true, element: root_prop ?? null }
    }, [])

    const sync_now = useCallback(
        (should_remeasure: boolean) => {
            const track_el = track_ref.current
            const grid_el = grid_ref.current
            if (!track_el || !grid_el) return

            // Freeze state while hidden (e.g., inactive ScreenSwitcher keep-alive panel with `display: none`).
            if (is_element_hidden(track_el)) {
                was_hidden_ref.current = true
                return
            }

            const track_width = track_el.getBoundingClientRect().width
            if (track_width <= 0) {
                was_hidden_ref.current = true
                return
            }

            const width_changed = Math.abs(track_width - last_track_width_ref.current) > METRIC_EPSILON
            const became_visible = was_hidden_ref.current
            last_track_width_ref.current = track_width
            was_hidden_ref.current = false

            let active_metrics = metrics_ref.current
            if (should_remeasure || width_changed || became_visible) {
                const measured = read_grid_metrics(grid_el, active_metrics)
                if (!are_metrics_equal(measured, active_metrics)) {
                    active_metrics = measured
                    metrics_ref.current = measured
                    set_metrics(measured)
                }
            }

            const resolved = resolve_scroll_root()
            if (!resolved.valid) return

            const next_range = compute_visible_range(
                track_el,
                resolved.element,
                item_count_ref.current,
                active_metrics,
                overscan_ref.current
            )

            set_range((prev) =>
                prev.start_row === next_range.start_row && prev.end_row === next_range.end_row ? prev : next_range
            )
        },
        [resolve_scroll_root]
    )

    const schedule_sync = useCallback(
        (should_remeasure: boolean) => {
            if (raf_id_ref.current !== null) {
                if (!should_remeasure) return
                cancelAnimationFrame(raf_id_ref.current)
            }
            raf_id_ref.current = requestAnimationFrame(() => {
                raf_id_ref.current = null
                sync_now(should_remeasure)
            })
        },
        [sync_now]
    )

    // Synchronous pre-paint measurement & range sync when item count, grid classes, or overscan change.
    useLayoutEffect(() => {
        sync_now(true)
    }, [items.length, grid_class_name, overscan_px, sync_now])

    // Attach scroll, window resize, and ResizeObserver listeners once refs (including parent scroll_root ref) are committed.
    useEffect(() => {
        const track_el = track_ref.current
        const grid_el = grid_ref.current
        if (!track_el || !grid_el) return

        const resolved = resolve_scroll_root()
        if (!resolved.valid) return

        // Initial post-commit sync (essential when scroll_root is a parent RefObject that commits after child layout effects).
        sync_now(true)

        const scroll_target: EventTarget = resolved.element ?? window
        const handle_scroll = () => {
            schedule_sync(false)
        }
        const handle_window_resize = () => {
            schedule_sync(true)
        }

        scroll_target.addEventListener("scroll", handle_scroll, { passive: true })
        window.addEventListener("resize", handle_window_resize, { passive: true })

        let resize_observer: ResizeObserver | null = null
        if (typeof ResizeObserver !== "undefined") {
            resize_observer = new ResizeObserver((entries) => {
                for (const entry of entries) {
                    if (entry.target === track_el) {
                        const next_width = entry.contentRect.width
                        if (next_width <= 0) {
                            was_hidden_ref.current = true
                            continue
                        }
                        if (
                            was_hidden_ref.current ||
                            Math.abs(next_width - last_track_width_ref.current) > METRIC_EPSILON
                        ) {
                            schedule_sync(true)
                        }
                    } else {
                        // External scroll container height changed (e.g. viewport resize or sheet animation settle).
                        schedule_sync(false)
                    }
                }
            })

            resize_observer.observe(track_el)
            if (resolved.element) {
                resize_observer.observe(resolved.element)
            }
        }

        return () => {
            scroll_target.removeEventListener("scroll", handle_scroll)
            window.removeEventListener("resize", handle_window_resize)
            resize_observer?.disconnect()
            if (raf_id_ref.current !== null) {
                cancelAnimationFrame(raf_id_ref.current)
                raf_id_ref.current = null
            }
        }
    }, [scroll_root, resolve_scroll_root, sync_now, schedule_sync])

    // Imperative handle for O(1) index scrolling even when the target item is not currently mounted.
    useImperativeHandle(
        ref,
        () => ({
            scroll_to_index(index: number, options?: VirtualGridScrollOptions) {
                const track_el = track_ref.current
                const grid_el = grid_ref.current
                const total_items = item_count_ref.current
                if (!track_el || !grid_el || total_items <= 0 || is_element_hidden(track_el)) return

                const resolved = resolve_scroll_root()
                if (!resolved.valid) return

                const current_metrics = read_grid_metrics(grid_el, metrics_ref.current)
                if (!are_metrics_equal(current_metrics, metrics_ref.current)) {
                    metrics_ref.current = current_metrics
                    set_metrics(current_metrics)
                }

                const clamped_index = Math.max(0, Math.min(total_items - 1, index))
                const row_index = Math.floor(clamped_index / current_metrics.columns)
                const row_stride = Math.max(1, current_metrics.row_height + current_metrics.row_gap)
                const item_top_in_track = row_index * row_stride
                const item_height = current_metrics.row_height

                const align = options?.align ?? "start"
                const behavior = options?.behavior ?? "auto"
                const offset = options?.offset ?? 0

                const scroll_element = resolved.element
                let viewport_height: number
                let current_scroll: number
                let item_scroll_top: number

                if (scroll_element) {
                    viewport_height = scroll_element.clientHeight
                    current_scroll = scroll_element.scrollTop
                    const track_offset =
                        track_el.getBoundingClientRect().top -
                        scroll_element.getBoundingClientRect().top +
                        current_scroll
                    item_scroll_top = track_offset + item_top_in_track
                } else {
                    viewport_height = window.innerHeight
                    current_scroll = window.scrollY
                    const track_offset = track_el.getBoundingClientRect().top + current_scroll
                    item_scroll_top = track_offset + item_top_in_track
                }

                let target_scroll = current_scroll
                if (align === "start") {
                    target_scroll = item_scroll_top - offset
                } else if (align === "center") {
                    target_scroll = item_scroll_top - (viewport_height - item_height) / 2 - offset
                } else if (align === "end") {
                    target_scroll = item_scroll_top - viewport_height + item_height - offset
                } else {
                    // "nearest"
                    if (item_scroll_top < current_scroll + offset) {
                        target_scroll = item_scroll_top - offset
                    } else if (item_scroll_top + item_height > current_scroll + viewport_height) {
                        target_scroll = item_scroll_top - viewport_height + item_height
                    } else {
                        return
                    }
                }

                const clamped_scroll = Math.max(0, target_scroll)
                if (scroll_element) {
                    scroll_element.scrollTo({ top: clamped_scroll, behavior })
                } else {
                    window.scrollTo({ top: clamped_scroll, behavior })
                }

                if (behavior !== "smooth") {
                    sync_now(false)
                }
            }
        }),
        [resolve_scroll_root, sync_now]
    )

    const row_count = compute_row_count(items.length, metrics.columns)
    const row_stride = Math.max(1, metrics.row_height + metrics.row_gap)
    const total_height =
        row_count > 0 ? row_count * metrics.row_height + Math.max(0, row_count - 1) * metrics.row_gap : 0

    const clamped_start_row = row_count > 0 ? Math.min(range.start_row, row_count - 1) : 0
    // When transitioning from empty to non-empty, render up to 2 rows on the initial pass so
    // the pre-paint measurement can inspect row 1 (capturing `:not(:first-child)` rules like `divide-y`).
    const effective_end_row = range.end_row < 0 ? Math.min(row_count - 1, 1) : range.end_row
    const clamped_end_row = row_count > 0 ? Math.max(clamped_start_row, Math.min(effective_end_row, row_count - 1)) : -1
    const offset_y = clamped_start_row * row_stride

    const slice_start_index = clamped_start_row * metrics.columns
    const slice_end_index =
        clamped_end_row >= clamped_start_row ? Math.min(items.length, (clamped_end_row + 1) * metrics.columns) : 0

    const visible_nodes: ReactNode[] = []
    const resolved_cell_class = join_classes("min-w-0", item_class_name)
    for (let index = slice_start_index; index < slice_end_index; index++) {
        const item = items[index]
        visible_nodes.push(
            <div key={get_item_key(item, index)} className={resolved_cell_class} data-virtual-index={index}>
                {render_item(item, index)}
            </div>
        )
    }

    return (
        <div className={className}>
            <div ref={track_ref} style={{ position: "relative", height: total_height }}>
                <div
                    ref={grid_ref}
                    className={join_classes("grid", grid_class_name)}
                    style={{
                        position: "absolute",
                        top: offset_y,
                        left: 0,
                        right: 0
                    }}
                >
                    {visible_nodes}
                </div>
            </div>
        </div>
    )
}

export { VirtualGrid }

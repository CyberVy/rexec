"use client"

import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { join_classes } from "../utils"

import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, Ref } from "react"

export type PagerProps = {
    children?: ReactNode
    index?: number
    default_index?: number
    on_change?: (index: number) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

const SETTLE_MS = 100
const DRAG_SLOP_PX = 8
const ALIGN_TOLERANCE_PX = 2

type SuppressReason = "align" | "jump"

type DragState = {
    pointer_id: number
    origin_x: number
    origin_y: number
    origin_scroll: number
    origin_index: number
    active: boolean
}

type PagerHandlers = {
    align_instant: (next_index: number, reason: SuppressReason) => void
    clear_settle: () => void
    schedule_settle: () => void
    commit: () => void
}

function clamp_index(index: number, count: number): number {
    if (count <= 0) return 0
    if (!Number.isFinite(index)) return 0
    return Math.min(count - 1, Math.max(0, Math.round(index)))
}

function page_index_from_scroll(scroll_left: number, page_width: number, count: number): number {
    if (count <= 0 || page_width <= 0) return 0
    return clamp_index(Math.round(scroll_left / page_width), count)
}

function page_key(page: ReactNode, page_index: number): string {
    if (isValidElement(page) && page.key != null) return String(page.key)
    return String(page_index)
}

/**
 * Horizontal pages with scroll-snap. Each direct child is one page.
 * on_change runs once the page has settled, not on every scroll frame.
 * An index pushed in from the parent scrolls the track and does not emit on_change.
 */
function Pager({ children, index, default_index = 0, on_change, className, ref }: PagerProps) {
    const pages = Children.toArray(children)
    const page_count = pages.length
    const can_page = page_count >= 2
    const is_controlled = index !== undefined
    const [internal_index, set_internal_index] = useState(() => clamp_index(default_index, page_count))
    const current_index = clamp_index(is_controlled ? index : internal_index, page_count)

    const [tracked_index, set_tracked_index] = useState(current_index)
    const [gesture_index, set_gesture_index] = useState<number | null>(null)
    if (tracked_index !== current_index) {
        set_tracked_index(current_index)
        set_gesture_index(null)
    }
    const shown_index = clamp_index(gesture_index ?? current_index, page_count)

    const scroller_ref = useRef<HTMLDivElement | null>(null)
    const settle_timer = useRef<number | null>(null)
    const ignore_scroll_ref = useRef(false)
    const suppress_ref = useRef<{ left: number; reason: SuppressReason } | null>(null)
    const pending_local_ref = useRef<number | null>(null)
    const touching_ref = useRef(false)
    const drag_ref = useRef<DragState | null>(null)
    const on_change_ref = useRef(on_change)
    const current_index_ref = useRef(current_index)
    const page_count_ref = useRef(page_count)
    const is_controlled_ref = useRef(is_controlled)
    const handlers_ref = useRef<PagerHandlers>({
        align_instant: () => {},
        clear_settle: () => {},
        schedule_settle: () => {},
        commit: () => {}
    })

    const clear_settle = () => {
        if (settle_timer.current != null) {
            window.clearTimeout(settle_timer.current)
            settle_timer.current = null
        }
    }

    const publish_gesture = () => {
        const el = scroller_ref.current
        const count = page_count_ref.current
        if (!el || count <= 0 || el.clientWidth <= 0) return
        const next = page_index_from_scroll(el.scrollLeft, el.clientWidth, count)
        const value = next === current_index_ref.current ? null : next
        set_gesture_index((prev) => (prev === value ? prev : value))
    }

    const align_instant = (next_index: number, reason: SuppressReason) => {
        const el = scroller_ref.current
        const count = page_count_ref.current
        if (!el || count <= 0 || el.clientWidth <= 0) return
        const left = clamp_index(next_index, count) * el.clientWidth
        if (Math.abs(el.scrollLeft - left) <= ALIGN_TOLERANCE_PX) {
            suppress_ref.current = null
            return
        }
        suppress_ref.current = { left, reason }
        ignore_scroll_ref.current = true
        el.scrollTo({ left, behavior: "auto" })
        ignore_scroll_ref.current = false
    }

    const commit = () => {
        if (ignore_scroll_ref.current || touching_ref.current || drag_ref.current?.active) return
        const el = scroller_ref.current
        const count = page_count_ref.current
        if (!el || count <= 0 || el.clientWidth <= 0) return
        const settled = page_index_from_scroll(el.scrollLeft, el.clientWidth, count)
        set_gesture_index((prev) => {
            const value = settled === current_index_ref.current ? null : settled
            return prev === value ? prev : value
        })
        if (settled === current_index_ref.current) return
        pending_local_ref.current = settled
        current_index_ref.current = settled
        if (!is_controlled_ref.current) set_internal_index(settled)
        on_change_ref.current?.(settled)
    }

    const schedule_settle = () => {
        clear_settle()
        settle_timer.current = window.setTimeout(() => {
            settle_timer.current = null
            commit()
        }, SETTLE_MS)
    }

    const go_to = (next_index: number) => {
        const count = page_count_ref.current
        if (count < 2) return
        const settled = clamp_index(next_index, count)
        align_instant(settled, "jump")
        const el = scroller_ref.current
        if (!el || el.clientWidth <= 0) return
        if (Math.abs(el.scrollLeft - settled * el.clientWidth) <= ALIGN_TOLERANCE_PX) {
            suppress_ref.current = null
            commit()
        }
    }

    useLayoutEffect(() => {
        on_change_ref.current = on_change
        page_count_ref.current = page_count
        is_controlled_ref.current = is_controlled
        handlers_ref.current = { align_instant, clear_settle, schedule_settle, commit }
        if (pending_local_ref.current !== current_index) current_index_ref.current = current_index
    })

    useLayoutEffect(() => {
        const el = scroller_ref.current
        const echoed = pending_local_ref.current === current_index
        if (echoed) pending_local_ref.current = null
        if (!el || page_count <= 0 || el.clientWidth <= 0) return
        const left = current_index * el.clientWidth
        if (Math.abs(el.scrollLeft - left) <= ALIGN_TOLERANCE_PX) return
        if (echoed && (touching_ref.current || drag_ref.current?.active)) return
        if (echoed && page_index_from_scroll(el.scrollLeft, el.clientWidth, page_count) === current_index) return
        handlers_ref.current.align_instant(current_index, "align")
    }, [current_index, page_count])

    useLayoutEffect(() => {
        const el = scroller_ref.current
        if (!el) return
        const observer = new ResizeObserver(() => {
            if (touching_ref.current || drag_ref.current?.active) return
            handlers_ref.current.align_instant(current_index_ref.current, "align")
        })
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        return () => {
            if (settle_timer.current != null) window.clearTimeout(settle_timer.current)
        }
    }, [])

    const bind_scroller = useCallback((node: HTMLDivElement | null) => {
        scroller_ref.current = node
        if (!node) return

        const stop_if_paging = (event: TouchEvent) => {
            if (page_count_ref.current >= 2) event.stopPropagation()
        }
        const on_touch_start = (event: TouchEvent) => {
            touching_ref.current = true
            suppress_ref.current = null
            handlers_ref.current.clear_settle()
            stop_if_paging(event)
        }
        const on_touch_move = (event: TouchEvent) => {
            stop_if_paging(event)
        }
        const on_touch_end = () => {
            touching_ref.current = false
            if (page_count_ref.current >= 2) handlers_ref.current.schedule_settle()
        }

        node.addEventListener("touchstart", on_touch_start, { passive: true })
        node.addEventListener("touchmove", on_touch_move, { passive: true })
        node.addEventListener("touchend", on_touch_end, { passive: true })
        node.addEventListener("touchcancel", on_touch_end, { passive: true })

        return () => {
            node.removeEventListener("touchstart", on_touch_start)
            node.removeEventListener("touchmove", on_touch_move)
            node.removeEventListener("touchend", on_touch_end)
            node.removeEventListener("touchcancel", on_touch_end)
            if (scroller_ref.current === node) scroller_ref.current = null
        }
    }, [])

    const handle_scroll = () => {
        if (ignore_scroll_ref.current) return
        const el = scroller_ref.current
        if (!el) return
        const suppress = suppress_ref.current
        if (suppress) {
            if (Math.abs(el.scrollLeft - suppress.left) <= ALIGN_TOLERANCE_PX) {
                const reason = suppress.reason
                suppress_ref.current = null
                if (reason === "jump") commit()
            }
            return
        }
        publish_gesture()
        if (touching_ref.current || drag_ref.current?.active) return
        schedule_settle()
    }

    const handle_scroll_end = () => {
        if (ignore_scroll_ref.current || touching_ref.current || drag_ref.current?.active) return
        const el = scroller_ref.current
        const suppress = suppress_ref.current
        if (suppress && el && Math.abs(el.scrollLeft - suppress.left) <= ALIGN_TOLERANCE_PX) {
            const reason = suppress.reason
            suppress_ref.current = null
            if (reason === "jump") commit()
            return
        }
        suppress_ref.current = null
        clear_settle()
        commit()
    }

    const end_drag = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = drag_ref.current
        if (!drag || event.pointerId !== drag.pointer_id) return
        const was_active = drag.active
        drag_ref.current = null
        const scroller = scroller_ref.current
        if (scroller) scroller.style.scrollSnapType = ""
        if (scroller?.hasPointerCapture(event.pointerId)) scroller.releasePointerCapture(event.pointerId)
        if (!was_active || !scroller || scroller.clientWidth <= 0) return
        const settled = page_index_from_scroll(scroller.scrollLeft, scroller.clientWidth, page_count_ref.current)
        go_to(settled)
        // A drag releases a click on whatever is under the pointer. Swallow that one click, not a later tap.
        const stop_click = (click_event: MouseEvent) => {
            click_event.preventDefault()
            click_event.stopPropagation()
            window.removeEventListener("click", stop_click, true)
        }
        window.addEventListener("click", stop_click, true)
        window.setTimeout(() => window.removeEventListener("click", stop_click, true), 0)
    }

    const handle_pointer_down = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== "mouse" || !event.isPrimary || event.button !== 0) return
        if (page_count_ref.current < 2) return
        const scroller = scroller_ref.current
        if (!scroller || !scroller.contains(event.target as Node)) return
        suppress_ref.current = null
        clear_settle()
        drag_ref.current = {
            pointer_id: event.pointerId,
            origin_x: event.clientX,
            origin_y: event.clientY,
            origin_scroll: scroller.scrollLeft,
            origin_index: page_index_from_scroll(scroller.scrollLeft, scroller.clientWidth, page_count_ref.current),
            active: false
        }
    }

    const handle_pointer_move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = drag_ref.current
        const scroller = scroller_ref.current
        if (!drag || !scroller || event.pointerId !== drag.pointer_id) return
        const delta_x = event.clientX - drag.origin_x
        const delta_y = event.clientY - drag.origin_y
        if (!drag.active) {
            if (Math.abs(delta_x) < DRAG_SLOP_PX && Math.abs(delta_y) < DRAG_SLOP_PX) return
            if (Math.abs(delta_x) <= Math.abs(delta_y)) {
                drag_ref.current = null
                return
            }
            drag.active = true
            scroller.style.scrollSnapType = "none"
            try {
                scroller.setPointerCapture(event.pointerId)
            } catch {
                // Synthetic pointers have no browser capture. Moves still bubble while the cursor stays over the track.
            }
        }
        const width = scroller.clientWidth
        const count = page_count_ref.current
        if (width <= 0 || count < 2) return
        const min_left = Math.max(0, (drag.origin_index - 1) * width)
        const max_left = Math.min((count - 1) * width, (drag.origin_index + 1) * width)
        scroller.scrollLeft = Math.min(max_left, Math.max(min_left, drag.origin_scroll - delta_x))
    }

    const handle_key_down = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (!can_page) return
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
        event.preventDefault()
        const scroller = scroller_ref.current
        const base =
            scroller && scroller.clientWidth > 0
                ? page_index_from_scroll(scroller.scrollLeft, scroller.clientWidth, page_count)
                : current_index
        go_to(base + (event.key === "ArrowRight" ? 1 : -1))
    }

    return (
        <div
            ref={ref}
            className={join_classes("flex w-full min-w-0 flex-col gap-3", className)}
            onPointerDown={handle_pointer_down}
            onPointerMove={handle_pointer_move}
            onPointerUp={end_drag}
            onPointerCancel={end_drag}
        >
            <div
                ref={bind_scroller}
                role="group"
                aria-label="Pages"
                tabIndex={can_page ? 0 : undefined}
                onScroll={handle_scroll}
                onScrollEnd={handle_scroll_end}
                onKeyDown={handle_key_down}
                className={join_classes(
                    "no-scrollbar min-h-0 w-full flex-1 focus-visible:shadow-[inset_0_0_0_2px_var(--ui-focus-ring)] focus-visible:outline-none",
                    can_page
                        ? "grid cursor-grab snap-x snap-mandatory auto-cols-[100%] grid-flow-col touch-pan-x overflow-x-auto overflow-y-hidden overscroll-x-contain active:cursor-grabbing"
                        : "overflow-hidden"
                )}
            >
                {pages.map((page, page_index) => (
                    <div
                        key={page_key(page, page_index)}
                        aria-hidden={page_index === shown_index ? undefined : true}
                        className="h-full min-h-0 min-w-0 snap-start snap-always"
                    >
                        {page}
                    </div>
                ))}
            </div>
            {can_page && (
                <div className="flex items-center justify-center gap-1">
                    {pages.map((page, page_index) => {
                        const selected = page_index === shown_index
                        return (
                            <button
                                key={page_key(page, page_index)}
                                type="button"
                                aria-label={`Page ${page_index + 1}`}
                                aria-current={selected ? "true" : undefined}
                                onClick={() => go_to(page_index)}
                                className="flex size-8 items-center justify-center rounded-full focus-visible:shadow-[inset_0_0_0_2px_var(--ui-focus-ring)] focus-visible:outline-none"
                            >
                                <span
                                    className={join_classes(
                                        "size-2 rounded-full border border-ui-label",
                                        selected ? "bg-ui-label" : "bg-transparent"
                                    )}
                                />
                            </button>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

export { Pager }

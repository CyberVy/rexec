"use client"

import { useRef, useState } from "react"
import { GripVertical } from "lucide-react"
import { useMergedRef } from "../hooks"
import { join_classes } from "../utils"

import type { PointerEvent, ReactNode, Ref } from "react"

export type SortableItem = {
    id: string
}

export type SortableProps<T extends SortableItem> = {
    items: readonly T[]
    on_reorder?: (ids: string[]) => void
    render_item: (item: T) => ReactNode
    className?: string
    ref?: Ref<HTMLDivElement>
}

const SLOP_PX = 4

type DragState = {
    pointer_id: number
    ids: string[]
    from_index: number
    hover_index: number
    origin_y: number
    offset_y: number
    armed: boolean
}

function resolve_hover_index(from_index: number, offset_y: number, heights: readonly number[]): number {
    let hover_index = from_index

    if (offset_y > 0) {
        let remaining = offset_y
        for (let index = from_index; index < heights.length - 1; index += 1) {
            const next_height = heights[index + 1] ?? 0
            if (next_height <= 0 || remaining < next_height / 2) break
            remaining -= next_height
            hover_index = index + 1
        }
        return hover_index
    }

    if (offset_y < 0) {
        let remaining = -offset_y
        for (let index = from_index; index > 0; index -= 1) {
            const previous_height = heights[index - 1] ?? 0
            if (previous_height <= 0 || remaining < previous_height / 2) break
            remaining -= previous_height
            hover_index = index - 1
        }
    }

    return hover_index
}

function reorder_ids(ids: readonly string[], from_index: number, hover_index: number): string[] {
    if (from_index === hover_index) return [...ids]
    const next_ids = [...ids]
    const [moved] = next_ids.splice(from_index, 1)
    if (moved === undefined) return [...ids]
    next_ids.splice(hover_index, 0, moved)
    return next_ids
}

function same_ids(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index])
}

function isolate_touch(node: HTMLDivElement | null) {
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
}

/**
 * Vertical list reorder. The grip handle is rendered here.
 * Row order stays on the caller's array until the pointer releases, then on_reorder receives the id list once.
 */
function Sortable<T extends SortableItem>({ items, on_reorder, render_item, className, ref }: SortableProps<T>) {
    const rows_ref = useRef(new Map<string, HTMLDivElement>())
    const drag_ref = useRef<DragState | null>(null)
    const [active_id, set_active_id] = useState<string | null>(null)
    const set_root_ref = useMergedRef(ref, isolate_touch)

    const row_heights = (ids: readonly string[]) => {
        return ids.map((id) => rows_ref.current.get(id)?.offsetHeight ?? 0)
    }

    const clear_row_motion = () => {
        for (const row of rows_ref.current.values()) {
            row.style.transition = "none"
            row.style.transform = ""
            row.style.zIndex = ""
            row.style.position = ""
        }
    }

    const apply_drag_motion = (drag: DragState) => {
        const heights = row_heights(drag.ids)
        const max_down = heights.slice(drag.from_index + 1).reduce((sum, height) => sum + height, 0)
        const max_up = heights.slice(0, drag.from_index).reduce((sum, height) => sum + height, 0)
        const offset_y = Math.max(-max_up, Math.min(max_down, drag.offset_y))
        drag.offset_y = offset_y
        const hover_index = resolve_hover_index(drag.from_index, offset_y, heights)
        drag.hover_index = hover_index
        const dragged_height = heights[drag.from_index] ?? 0

        drag.ids.forEach((id, index) => {
            const row = rows_ref.current.get(id)
            if (!row) return
            let shift_px = 0
            if (index === drag.from_index) shift_px = offset_y
            else if (drag.from_index < hover_index && index > drag.from_index && index <= hover_index) {
                shift_px = -dragged_height
            } else if (hover_index < drag.from_index && index >= hover_index && index < drag.from_index) {
                shift_px = dragged_height
            }

            const is_dragged = index === drag.from_index
            row.style.transition = is_dragged ? "none" : "transform 160ms ease-out"
            row.style.transform = shift_px === 0 ? "" : `translateY(${shift_px}px)`
            row.style.zIndex = is_dragged ? "1" : ""
            row.style.position = is_dragged ? "relative" : ""
        })
    }

    const finish_drag = (event: PointerEvent<HTMLButtonElement>) => {
        const drag = drag_ref.current
        if (!drag || event.pointerId !== drag.pointer_id) return
        drag_ref.current = null
        clear_row_motion()
        set_active_id(null)

        const next_ids = reorder_ids(drag.ids, drag.from_index, drag.hover_index)
        if (!drag.armed || same_ids(drag.ids, next_ids)) return
        on_reorder?.(next_ids)
    }

    const handle_pointer_down = (item_id: string) => (event: PointerEvent<HTMLButtonElement>) => {
        if (!event.isPrimary || event.button !== 0) return
        const ids = items.map((item) => item.id)
        const from_index = ids.indexOf(item_id)
        if (from_index < 0) return

        event.stopPropagation()
        clear_row_motion()
        drag_ref.current = {
            pointer_id: event.pointerId,
            ids,
            from_index,
            hover_index: from_index,
            origin_y: event.clientY,
            offset_y: 0,
            armed: false
        }
        set_active_id(item_id)
        try {
            event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
            // Capture is rejected when the pointer is already gone. Move and up stay on the handle.
        }
    }

    const handle_pointer_move = (event: PointerEvent<HTMLButtonElement>) => {
        const drag = drag_ref.current
        if (!drag || event.pointerId !== drag.pointer_id) return
        const offset_y = event.clientY - drag.origin_y
        if (!drag.armed) {
            if (Math.abs(offset_y) < SLOP_PX) return
            drag.armed = true
        }
        event.stopPropagation()
        drag.offset_y = offset_y
        apply_drag_motion(drag)
    }

    return (
        <div
            ref={set_root_ref}
            className={join_classes(
                "flex flex-col overflow-hidden rounded-2xl border border-ui-border bg-background",
                className
            )}
        >
            {items.map((item) => (
                <div
                    key={item.id}
                    ref={(node) => {
                        if (node) rows_ref.current.set(item.id, node)
                        else rows_ref.current.delete(item.id)
                    }}
                    className={join_classes(
                        "flex items-stretch border-b border-ui-separator bg-background last:border-b-0",
                        active_id === item.id && "relative z-1 shadow-ui-elevated"
                    )}
                >
                    <button
                        type="button"
                        aria-label={`Reorder ${item.id}`}
                        className="flex w-11 shrink-0 cursor-grab touch-none items-center justify-center text-ui-label-tertiary select-none active:cursor-grabbing"
                        onPointerDown={handle_pointer_down(item.id)}
                        onPointerMove={handle_pointer_move}
                        onPointerUp={finish_drag}
                        onPointerCancel={finish_drag}
                    >
                        <GripVertical size={16} aria-hidden="true" />
                    </button>
                    <div className="min-w-0 flex-1">{render_item(item)}</div>
                </div>
            ))}
        </div>
    )
}

export { Sortable }

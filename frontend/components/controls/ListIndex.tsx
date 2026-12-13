"use client"

import { useCallback, useRef } from "react"
import { useMergedRef } from "../hooks"
import { join_classes } from "../utils"

import type { PointerEvent, Ref } from "react"

export type ListIndexProps = {
    indexes: readonly string[]
    active?: string
    on_select?: (index: string) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

/**
 * Vertical index rail. It reports the letter under the pointer and does not scroll or store rows.
 * Dragging across the rail calls on_select once per letter change.
 */
function ListIndex({ indexes, active, on_select, className, ref }: ListIndexProps) {
    const rail_ref = useRef<HTMLDivElement>(null)
    const dragging_ref = useRef(false)
    const last_index_ref = useRef<string | null>(null)

    const bind_rail = useCallback((node: HTMLDivElement | null) => {
        rail_ref.current = node
        if (!node) return

        const stop = (event: TouchEvent) => {
            event.stopPropagation()
        }

        node.addEventListener("touchstart", stop, { passive: true })
        node.addEventListener("touchmove", stop, { passive: true })

        return () => {
            node.removeEventListener("touchstart", stop)
            node.removeEventListener("touchmove", stop)
            if (rail_ref.current === node) rail_ref.current = null
        }
    }, [])

    const set_rail_ref = useMergedRef(ref, bind_rail)

    const select_at_y = (client_y: number) => {
        const rail = rail_ref.current
        if (!rail || indexes.length === 0) return
        const rect = rail.getBoundingClientRect()
        if (rect.height <= 0) return
        const ratio = (client_y - rect.top) / rect.height
        const position = Math.min(indexes.length - 1, Math.max(0, Math.floor(ratio * indexes.length)))
        const next_index = indexes[position]
        if (!next_index || next_index === last_index_ref.current) return
        last_index_ref.current = next_index
        on_select?.(next_index)
    }

    const handle_pointer_down = (event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0) return
        dragging_ref.current = true
        last_index_ref.current = null
        event.stopPropagation()
        try {
            event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
            // Capture is rejected when the pointer is already gone. Move and up stay on the rail.
        }
    }

    const handle_pointer_move = (event: PointerEvent<HTMLDivElement>) => {
        if (!dragging_ref.current) return
        event.stopPropagation()
        select_at_y(event.clientY)
    }

    const handle_pointer_up = (event: PointerEvent<HTMLDivElement>) => {
        if (!dragging_ref.current) return
        dragging_ref.current = false
        event.stopPropagation()
        // Click is dispatched after pointerup in the same turn. Keep the last letter until then
        // so the click does not report the letter a drag already reported.
        window.setTimeout(() => {
            last_index_ref.current = null
        }, 0)
    }

    return (
        <div
            ref={set_rail_ref}
            role="navigation"
            aria-label="Index"
            className={join_classes("flex w-5 shrink-0 touch-none flex-col items-center select-none", className)}
            onPointerDown={handle_pointer_down}
            onPointerMove={handle_pointer_move}
            onPointerUp={handle_pointer_up}
            onPointerCancel={handle_pointer_up}
        >
            {indexes.map((index) => {
                const is_active = index === active
                return (
                    <button
                        key={index}
                        type="button"
                        aria-current={is_active ? "true" : undefined}
                        onClick={() => {
                            if (last_index_ref.current === index) {
                                last_index_ref.current = null
                                return
                            }
                            on_select?.(index)
                        }}
                        className={join_classes(
                            "flex min-h-4 w-5 flex-1 items-center justify-center text-[10px] leading-none",
                            is_active ? "font-semibold text-ui-label" : "font-medium text-ui-label-tertiary"
                        )}
                    >
                        {index}
                    </button>
                )
            })}
        </div>
    )
}

export { ListIndex }

"use client"

import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { useMergedRef } from "../hooks"
import { join_classes } from "../utils"

import type { PointerEvent, ReactNode, Ref, MouseEvent } from "react"

export type SwipeoutActionTone = "default" | "destructive"

export type SwipeoutAction = {
    key: string
    label: ReactNode
    tone?: SwipeoutActionTone
    on_click?: () => void
}

export type SwipeoutProps = {
    leading?: SwipeoutAction[]
    trailing?: SwipeoutAction[]
    children?: ReactNode
    className?: string
    ref?: Ref<HTMLDivElement>
}

const SLOP_PX = 8
const SNAP_MS = 180

type DragAxis = "undecided" | "x" | "y"
type OpenSide = "leading" | "trailing" | null

type DragState = {
    pointer_id: number
    origin_x: number
    origin_y: number
    origin_offset: number
    axis: DragAxis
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

function read_translate_x(node: HTMLElement): number {
    const transform = getComputedStyle(node).transform
    if (!transform || transform === "none") return 0
    return new DOMMatrix(transform).m41
}

/**
 * Row that slides sideways to reveal leading or trailing actions.
 * Touch gestures stop at this row so an ancestor ScreenSwitcher does not treat them as a page swipe.
 * Releasing short of half the action width snaps shut. Actions only run their on_click.
 */
function Swipeout({ leading = [], trailing = [], children, className, ref }: SwipeoutProps) {
    const content_ref = useRef<HTMLDivElement>(null)
    const leading_ref = useRef<HTMLDivElement>(null)
    const trailing_ref = useRef<HTMLDivElement>(null)
    const leading_width_ref = useRef(0)
    const trailing_width_ref = useRef(0)
    const offset_ref = useRef(0)
    const drag_ref = useRef<DragState | null>(null)
    const snap_ref = useRef<Animation | null>(null)
    const suppress_click_ref = useRef(false)
    const [open_side, set_open_side] = useState<OpenSide>(null)
    const set_root_ref = useMergedRef(ref, isolate_touch)

    const measure_actions = () => {
        leading_width_ref.current = leading_ref.current?.offsetWidth ?? 0
        trailing_width_ref.current = trailing_ref.current?.offsetWidth ?? 0
    }

    const write_offset = (offset_px: number) => {
        offset_ref.current = offset_px
        const node = content_ref.current
        if (!node) return
        node.style.transform = offset_px === 0 ? "" : `translateX(${offset_px}px)`
    }

    const clamp_offset = (offset_px: number) => {
        return Math.max(-trailing_width_ref.current, Math.min(leading_width_ref.current, offset_px))
    }

    const commit_visual_offset = () => {
        const node = content_ref.current
        const visual = node ? read_translate_x(node) : offset_ref.current
        snap_ref.current?.cancel()
        snap_ref.current = null
        write_offset(visual)
        return visual
    }

    const settle_offset = useCallback((target_px: number) => {
        const node = content_ref.current
        const side: OpenSide = target_px > 0 ? "leading" : target_px < 0 ? "trailing" : null
        set_open_side((current) => (current === side ? current : side))
        if (!node) {
            offset_ref.current = target_px
            return
        }

        const from_px = read_translate_x(node)
        snap_ref.current?.cancel()
        if (Math.abs(from_px - target_px) < 1) {
            snap_ref.current = null
            write_offset(target_px)
            return
        }

        const animation = node.animate(
            [{ transform: `translateX(${from_px}px)` }, { transform: `translateX(${target_px}px)` }],
            { duration: SNAP_MS, easing: "ease-out", fill: "both" }
        )
        snap_ref.current = animation
        write_offset(target_px)
        animation.finished
            .then(() => {
                if (snap_ref.current !== animation) return
                snap_ref.current = null
                animation.cancel()
                write_offset(target_px)
            })
            .catch(() => {})
    }, [])

    useLayoutEffect(() => {
        measure_actions()
    })

    useLayoutEffect(() => {
        return () => {
            snap_ref.current?.cancel()
        }
    }, [])

    const handle_pointer_down = (event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0) return
        measure_actions()
        const origin_offset = commit_visual_offset()
        drag_ref.current = {
            pointer_id: event.pointerId,
            origin_x: event.clientX,
            origin_y: event.clientY,
            origin_offset,
            axis: "undecided"
        }
    }

    const handle_pointer_move = (event: PointerEvent<HTMLDivElement>) => {
        const drag = drag_ref.current
        if (!drag || event.pointerId !== drag.pointer_id) return

        const delta_x = event.clientX - drag.origin_x
        const delta_y = event.clientY - drag.origin_y

        if (drag.axis === "undecided") {
            if (Math.abs(delta_x) < SLOP_PX && Math.abs(delta_y) < SLOP_PX) return
            if (Math.abs(delta_x) <= Math.abs(delta_y)) {
                drag.axis = "y"
                return
            }
            drag.axis = "x"
            event.stopPropagation()
            try {
                event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
                // Capture is rejected when the pointer is already gone. Move and up stay on the row.
            }
        }

        if (drag.axis !== "x") return
        event.stopPropagation()
        write_offset(clamp_offset(drag.origin_offset + delta_x))
    }

    const handle_pointer_up = (event: PointerEvent<HTMLDivElement>) => {
        const drag = drag_ref.current
        if (!drag || event.pointerId !== drag.pointer_id) return
        drag_ref.current = null

        const delta_x = event.clientX - drag.origin_x
        const delta_y = event.clientY - drag.origin_y
        const moved = Math.hypot(delta_x, delta_y)

        if (drag.axis !== "x") {
            if (Math.abs(offset_ref.current) > 1 && moved < SLOP_PX) {
                suppress_click_ref.current = true
                settle_offset(0)
            }
            return
        }

        suppress_click_ref.current = true
        const offset_px = offset_ref.current
        const opening_leading = offset_px > 0
        const width_px = opening_leading ? leading_width_ref.current : trailing_width_ref.current
        if (width_px > 0 && Math.abs(offset_px) >= width_px * 0.5) {
            settle_offset(opening_leading ? width_px : -width_px)
            return
        }
        settle_offset(0)
    }

    const handle_click_capture = (event: MouseEvent<HTMLDivElement>) => {
        if (!suppress_click_ref.current) return
        suppress_click_ref.current = false
        event.preventDefault()
        event.stopPropagation()
    }

    const run_action = (action: SwipeoutAction) => {
        action.on_click?.()
        settle_offset(0)
    }

    return (
        <div ref={set_root_ref} className={join_classes("relative overflow-hidden touch-pan-y", className)}>
            {leading.length > 0 && (
                <div ref={leading_ref} inert={open_side !== "leading"} className="absolute inset-y-0 left-0 z-0 flex">
                    {leading.map((action) => (
                        <ActionButton key={action.key} action={action} on_click={run_action} />
                    ))}
                </div>
            )}
            {trailing.length > 0 && (
                <div
                    ref={trailing_ref}
                    inert={open_side !== "trailing"}
                    className="absolute inset-y-0 right-0 z-0 flex"
                >
                    {trailing.map((action) => (
                        <ActionButton key={action.key} action={action} on_click={run_action} />
                    ))}
                </div>
            )}
            <div
                ref={content_ref}
                className="relative z-1 bg-background"
                onPointerDown={handle_pointer_down}
                onPointerMove={handle_pointer_move}
                onPointerUp={handle_pointer_up}
                onPointerCancel={handle_pointer_up}
                onClickCapture={handle_click_capture}
            >
                {children}
            </div>
        </div>
    )
}

function ActionButton({ action, on_click }: { action: SwipeoutAction; on_click: (action: SwipeoutAction) => void }) {
    const is_destructive = action.tone === "destructive"

    return (
        <button
            type="button"
            onClick={() => on_click(action)}
            className={join_classes(
                "flex min-w-16 items-center justify-center px-3 text-xs font-semibold whitespace-nowrap select-none",
                is_destructive ? "bg-ui-destructive/15 text-ui-destructive" : "bg-ui-fill-solid text-ui-label-inverse"
            )}
        >
            {action.label}
        </button>
    )
}

export { Swipeout }

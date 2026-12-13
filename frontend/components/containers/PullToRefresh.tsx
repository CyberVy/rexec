"use client"

import { useCallback, useLayoutEffect, useRef } from "react"
import { join_classes } from "../utils"
import { Preloader } from "../views/Preloader"

import type { PointerEvent, ReactNode, Ref } from "react"

export type PullToRefreshProps = {
    refreshing: boolean
    on_refresh?: () => void
    children?: ReactNode
    className?: string
    ref?: Ref<HTMLDivElement>
}

const SLOP_PX = 8
const PULL_DAMPING = 0.7
const PULL_THRESHOLD_PX = 48
const PULL_MAX_PX = 88
const INDICATOR_PX = 40
const SNAP_MS = 180

type DragAxis = "undecided" | "pull" | "ignore"

type DragState = {
    pointer_id: number
    origin_x: number
    origin_y: number
    axis: DragAxis
}

function opacity_for(offset_px: number, settled: boolean): number {
    if (offset_px <= 0) return 0
    if (settled) return 1
    return Math.min(1, offset_px / PULL_THRESHOLD_PX)
}

/**
 * Scroll container that calls on_refresh when a downward pull at the top passes the threshold.
 * refreshing keeps the indicator open. The component does not take a Promise. The caller sets refreshing back to false.
 * The indicator ring uses the former sm size. sm is 20px.
 */
function PullToRefresh({ refreshing, on_refresh, children, className, ref }: PullToRefreshProps) {
    const scroller_ref = useRef<HTMLDivElement>(null)
    const motion_ref = useRef<HTMLDivElement>(null)
    const indicator_ref = useRef<HTMLDivElement>(null)
    const drag_ref = useRef<DragState | null>(null)
    const offset_ref = useRef(0)
    const snap_ref = useRef<Animation | null>(null)
    const fade_ref = useRef<Animation | null>(null)
    const armed_ref = useRef(false)

    const apply_offset = (offset_px: number, settled = false) => {
        offset_ref.current = offset_px
        const motion = motion_ref.current
        const indicator = indicator_ref.current
        if (motion) motion.style.transform = offset_px > 0 ? `translateY(${offset_px}px)` : ""
        if (indicator) indicator.style.opacity = String(opacity_for(offset_px, settled))
    }

    const cancel_snap = () => {
        snap_ref.current?.cancel()
        fade_ref.current?.cancel()
        snap_ref.current = null
        fade_ref.current = null
    }

    const read_offset = () => {
        const motion = motion_ref.current
        if (!motion) return offset_ref.current
        const transform = getComputedStyle(motion).transform
        if (!transform || transform === "none") return 0
        return Math.max(0, new DOMMatrix(transform).m42)
    }

    const snap_to = (target_px: number) => {
        const motion = motion_ref.current
        const from_px = read_offset()
        cancel_snap()
        if (!motion || Math.abs(from_px - target_px) < 1) {
            apply_offset(target_px, target_px > 0)
            return
        }

        const animation = motion.animate(
            [
                { transform: `translateY(${from_px}px)` },
                { transform: target_px > 0 ? `translateY(${target_px}px)` : "translateY(0px)" }
            ],
            { duration: SNAP_MS, easing: "ease-out", fill: "both" }
        )
        const fade = indicator_ref.current?.animate(
            [{ opacity: opacity_for(from_px, false) }, { opacity: opacity_for(target_px, target_px > 0) }],
            { duration: SNAP_MS, easing: "ease-out", fill: "both" }
        )
        snap_ref.current = animation
        fade_ref.current = fade ?? null
        apply_offset(target_px, target_px > 0)
        animation.finished
            .then(() => {
                if (snap_ref.current !== animation) return
                animation.cancel()
                fade?.cancel()
                snap_ref.current = null
                fade_ref.current = null
                apply_offset(target_px, target_px > 0)
            })
            .catch(() => {})
    }

    const bind_scroller = useCallback((node: HTMLDivElement | null) => {
        scroller_ref.current = node
        if (!node) return

        const stop_start = (event: TouchEvent) => {
            event.stopPropagation()
        }
        const stop_move = (event: TouchEvent) => {
            event.stopPropagation()
            if (drag_ref.current?.axis !== "pull") return
            if (event.cancelable) event.preventDefault()
        }

        node.addEventListener("touchstart", stop_start, { passive: true })
        node.addEventListener("touchmove", stop_move, { passive: false })

        return () => {
            node.removeEventListener("touchstart", stop_start)
            node.removeEventListener("touchmove", stop_move)
            if (scroller_ref.current === node) scroller_ref.current = null
        }
    }, [])

    useLayoutEffect(() => {
        if (drag_ref.current?.axis === "pull") return

        if (refreshing) {
            armed_ref.current = true
            if (snap_ref.current) return
            if (offset_ref.current < INDICATOR_PX - 1) snap_to(INDICATOR_PX)
            else apply_offset(INDICATOR_PX, true)
            return
        }

        if (!armed_ref.current) return
        armed_ref.current = false
        snap_to(0)
    }, [refreshing])

    useLayoutEffect(() => {
        return () => {
            snap_ref.current?.cancel()
            fade_ref.current?.cancel()
        }
    }, [])

    const handle_pointer_down = (event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0) return
        if (refreshing || armed_ref.current) return
        const visual_px = read_offset()
        cancel_snap()
        apply_offset(visual_px, false)
        drag_ref.current = {
            pointer_id: event.pointerId,
            origin_x: event.clientX,
            origin_y: event.clientY,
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
            const scroller = scroller_ref.current
            const at_top = (scroller?.scrollTop ?? 0) <= 1
            if (!at_top || delta_y <= 0 || Math.abs(delta_x) > Math.abs(delta_y)) {
                drag.axis = "ignore"
                return
            }
            drag.axis = "pull"
            event.stopPropagation()
            try {
                event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
                // Capture is rejected when the pointer is already gone. Move and up stay on the scroller.
            }
        }

        if (drag.axis !== "pull") return
        event.stopPropagation()
        const pulled_px = Math.min(PULL_MAX_PX, Math.max(0, delta_y * PULL_DAMPING))
        apply_offset(pulled_px, false)
    }

    const handle_pointer_up = (event: PointerEvent<HTMLDivElement>) => {
        const drag = drag_ref.current
        if (!drag || event.pointerId !== drag.pointer_id) return
        drag_ref.current = null
        if (drag.axis !== "pull") return

        if (offset_ref.current >= PULL_THRESHOLD_PX) {
            armed_ref.current = true
            snap_to(INDICATOR_PX)
            on_refresh?.()
            return
        }
        snap_to(0)
    }

    return (
        <div ref={ref} className={join_classes("relative overflow-hidden", className)}>
            <div
                ref={bind_scroller}
                className="h-full touch-pan-y overflow-y-auto overscroll-y-none"
                onPointerDown={handle_pointer_down}
                onPointerMove={handle_pointer_move}
                onPointerUp={handle_pointer_up}
                onPointerCancel={handle_pointer_up}
            >
                <div ref={motion_ref} className="min-h-full">
                    {children}
                </div>
            </div>
            <div
                ref={indicator_ref}
                aria-hidden={refreshing ? undefined : true}
                className="pointer-events-none absolute inset-x-0 top-0 z-1 flex h-10 items-center justify-center bg-background opacity-0"
            >
                <Preloader size={20} className="text-ui-label-secondary" />
            </div>
        </div>
    )
}

export { PullToRefresh }

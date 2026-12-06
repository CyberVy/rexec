"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useEscapeKey, useMergedRef } from "../hooks"
import { join_classes } from "../utils"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { CSSProperties, ReactNode, Ref } from "react"
import type { TransitionStyle } from "./Transition"

const DEFAULT_ENTER_FROM: TransitionStyle = { opacity: 0, transform: "scale(0.95)" }
const DEFAULT_ENTER_TO: TransitionStyle = { opacity: 1, transform: "scale(1)" }

export type PopoverPosition = "bottom-left" | "bottom-right" | "top-left" | "top-right"

export type PopoverProps = {
    open: boolean
    on_close?: () => void
    position?: PopoverPosition
    offset?: number
    viewport_padding?: number
    z_index?: number
    enable_escape?: boolean
    close_on_outside_click?: boolean
    unmount_on_exit?: boolean
    duration?: number
    easing?: string
    enter_from?: TransitionStyle
    enter_to?: TransitionStyle
    exit_from?: TransitionStyle
    exit_to?: TransitionStyle
    className?: string
    panel_class_name?: string
    trigger: ReactNode
    children: ReactNode
    ref?: Ref<HTMLDivElement>
}

type PopoverCoords = {
    top: number
    left: number
    origin: string
}

function compute_popover_coords(
    anchor: DOMRect,
    panel_width: number,
    panel_height: number,
    position: PopoverPosition,
    offset: number,
    viewport_padding: number
): PopoverCoords {
    const viewport_width = window.innerWidth
    const viewport_height = window.innerHeight
    const [vertical, horizontal] = position.split("-") as ["bottom" | "top", "left" | "right"]

    const space_below = viewport_height - anchor.bottom - offset - viewport_padding
    const space_above = anchor.top - offset - viewport_padding

    let effective_vertical: "bottom" | "top" = vertical
    if (vertical === "bottom" && panel_height > space_below && space_above > space_below) {
        effective_vertical = "top"
    } else if (vertical === "top" && panel_height > space_above && space_below > space_above) {
        effective_vertical = "bottom"
    }

    const raw_top = effective_vertical === "bottom" ? anchor.bottom + offset : anchor.top - offset - panel_height
    const max_top = Math.max(viewport_padding, viewport_height - panel_height - viewport_padding)
    const top = Math.min(Math.max(raw_top, viewport_padding), max_top)

    const raw_left = horizontal === "left" ? anchor.left : anchor.right - panel_width
    const max_left = Math.max(viewport_padding, viewport_width - panel_width - viewport_padding)
    const left = Math.min(Math.max(raw_left, viewport_padding), max_left)

    const origin_y = effective_vertical === "bottom" ? "top" : "bottom"
    const origin_x = horizontal === "left" ? "left" : "right"

    return {
        top,
        left,
        origin: `${origin_y} ${origin_x}`
    }
}

/**
 * Anchored overlay presentation mounted via Portal so it escapes parent overflow and stacking contexts,
 * handling viewport-clamped positioning, auto-flip, transitions, Escape key dismissal, and outside pointer dismissal.
 */
function Popover({
    open,
    on_close,
    position = "bottom-right",
    offset = 6,
    viewport_padding = 8,
    z_index = 60,
    enable_escape = true,
    close_on_outside_click = true,
    unmount_on_exit = true,
    duration = 250,
    easing = "ease-in-out",
    enter_from = DEFAULT_ENTER_FROM,
    enter_to = DEFAULT_ENTER_TO,
    exit_from,
    exit_to,
    className,
    panel_class_name,
    trigger,
    children,
    ref
}: PopoverProps) {
    const root_ref = useRef<HTMLDivElement | null>(null)
    const panel_ref = useRef<HTMLDivElement | null>(null)
    const set_root_ref = useMergedRef(root_ref, ref)
    const on_close_ref = useRef(on_close)

    const [coords, set_coords] = useState<PopoverCoords | null>(null)
    const [portal_container, set_portal_container] = useState<Element | null>(null)

    useLayoutEffect(() => {
        on_close_ref.current = on_close
    }, [on_close])

    useEscapeKey(open && enable_escape, on_close)

    const update_position = useCallback(() => {
        const anchor_el = root_ref.current
        const panel_el = panel_ref.current
        if (!anchor_el || !panel_el) return

        const fullscreen_el = document.fullscreenElement
        const next_container = fullscreen_el && fullscreen_el.contains(anchor_el) ? fullscreen_el : null
        set_portal_container((prev) => (prev === next_container ? prev : next_container))

        const anchor_rect = anchor_el.getBoundingClientRect()
        const next_coords = compute_popover_coords(
            anchor_rect,
            panel_el.offsetWidth,
            panel_el.offsetHeight,
            position,
            offset,
            viewport_padding
        )

        set_coords((prev) =>
            prev && prev.top === next_coords.top && prev.left === next_coords.left && prev.origin === next_coords.origin
                ? prev
                : next_coords
        )
    }, [position, offset, viewport_padding])

    useLayoutEffect(() => {
        if (!open) return
        update_position()
    }, [open, update_position])

    useEffect(() => {
        if (!open) return

        const handle_reposition = () => update_position()
        window.addEventListener("resize", handle_reposition)
        window.addEventListener("scroll", handle_reposition, true)

        const resize_observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handle_reposition) : null
        if (resize_observer) {
            if (root_ref.current) resize_observer.observe(root_ref.current)
            if (panel_ref.current) resize_observer.observe(panel_ref.current)
        }

        return () => {
            window.removeEventListener("resize", handle_reposition)
            window.removeEventListener("scroll", handle_reposition, true)
            resize_observer?.disconnect()
        }
    }, [open, update_position])

    useEffect(() => {
        if (!open || !close_on_outside_click) return

        const handle_pointer_down = (event: PointerEvent) => {
            const target = event.target
            if (!(target instanceof Node)) return
            if (root_ref.current?.contains(target)) return
            if (panel_ref.current?.contains(target)) return
            on_close_ref.current?.()
        }

        document.addEventListener("pointerdown", handle_pointer_down)
        return () => document.removeEventListener("pointerdown", handle_pointer_down)
    }, [open, close_on_outside_click])

    const panel_style: CSSProperties = coords
        ? {
              zIndex: z_index,
              top: coords.top,
              left: coords.left,
              transformOrigin: coords.origin
          }
        : {
              zIndex: z_index,
              top: 0,
              left: 0,
              visibility: "hidden"
          }

    return (
        <div ref={set_root_ref} className={join_classes("relative inline-flex", className)}>
            {trigger}
            <Portal container={portal_container}>
                <Transition
                    ref={panel_ref}
                    show={open}
                    enter_from={enter_from}
                    enter_to={enter_to}
                    exit_from={exit_from}
                    exit_to={exit_to}
                    duration={duration}
                    easing={easing}
                    mount_on_init={false}
                    unmount_on_exit={unmount_on_exit}
                    style={panel_style}
                    className={join_classes("fixed", !open && "pointer-events-none", panel_class_name)}
                >
                    {children}
                </Transition>
            </Portal>
        </div>
    )
}

export { Popover }

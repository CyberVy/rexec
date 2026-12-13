"use client"

import { cloneElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useMergedRef } from "../hooks"
import { join_classes } from "../utils"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { FocusEvent, ReactNode, Ref } from "react"

export type TooltipPlacement = "top" | "bottom"

export type TooltipProps = {
    content: ReactNode
    children: ReactNode
    placement?: TooltipPlacement
    z_index?: number
    className?: string
    ref?: Ref<HTMLSpanElement>
}

type TooltipCoords = {
    top: number
    left: number
}

const OFFSET_PX = 8
const VIEWPORT_PADDING_PX = 8

function compute_tooltip_coords(
    anchor: DOMRect,
    panel_width: number,
    panel_height: number,
    placement: TooltipPlacement
): TooltipCoords {
    const space_above = anchor.top - OFFSET_PX - VIEWPORT_PADDING_PX
    const space_below = window.innerHeight - anchor.bottom - OFFSET_PX - VIEWPORT_PADDING_PX

    let effective: TooltipPlacement = placement
    if (placement === "top" && panel_height > space_above && space_below > space_above) {
        effective = "bottom"
    } else if (placement === "bottom" && panel_height > space_below && space_above > space_below) {
        effective = "top"
    }

    const raw_top = effective === "bottom" ? anchor.bottom + OFFSET_PX : anchor.top - OFFSET_PX - panel_height
    const max_top = Math.max(VIEWPORT_PADDING_PX, window.innerHeight - panel_height - VIEWPORT_PADDING_PX)
    const top = Math.min(Math.max(raw_top, VIEWPORT_PADDING_PX), max_top)

    const raw_left = anchor.left + anchor.width / 2 - panel_width / 2
    const max_left = Math.max(VIEWPORT_PADDING_PX, window.innerWidth - panel_width - VIEWPORT_PADDING_PX)
    const left = Math.min(Math.max(raw_left, VIEWPORT_PADDING_PX), max_left)

    return { top, left }
}

function render_trigger(children: ReactNode, described_by: string | undefined): ReactNode {
    if (!isValidElement<{ "aria-describedby"?: string }>(children)) return children

    const existing = children.props["aria-describedby"]
    const described = [existing, described_by].filter(Boolean).join(" ") || undefined
    return cloneElement(children, { "aria-describedby": described })
}

/**
 * Hover and focus hint, portaled so overflow on the trigger's card cannot clip it.
 * It is not a click toggle and does not dismiss on outside pointer or Escape.
 */
function Tooltip({ content, children, placement = "top", z_index = 60, className, ref }: TooltipProps) {
    const tooltip_id = useId()
    const root_ref = useRef<HTMLSpanElement>(null)
    const panel_ref = useRef<HTMLDivElement>(null)
    const set_root_ref = useMergedRef(root_ref, ref)
    const hover_ref = useRef(false)
    const focus_ref = useRef(false)

    const [open, set_open] = useState(false)
    const [coords, set_coords] = useState<TooltipCoords | null>(null)
    const [portal_container, set_portal_container] = useState<Element | null>(null)

    const publish_open = () => {
        set_open(hover_ref.current || focus_ref.current)
    }

    const update_position = useCallback(() => {
        const anchor_el = root_ref.current
        const panel_el = panel_ref.current
        if (!anchor_el || !panel_el) return

        const fullscreen_el = document.fullscreenElement
        const next_container = fullscreen_el && fullscreen_el.contains(anchor_el) ? fullscreen_el : null
        set_portal_container((prev) => (prev === next_container ? prev : next_container))

        if (panel_el.offsetWidth === 0 && panel_el.offsetHeight === 0) return

        const next_coords = compute_tooltip_coords(
            anchor_el.getBoundingClientRect(),
            panel_el.offsetWidth,
            panel_el.offsetHeight,
            placement
        )
        set_coords((prev) =>
            prev && prev.top === next_coords.top && prev.left === next_coords.left ? prev : next_coords
        )
    }, [placement])

    useLayoutEffect(() => {
        if (!open) return
        update_position()
    }, [open, update_position, content])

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

    const handle_mouse_enter = () => {
        hover_ref.current = true
        publish_open()
    }

    const handle_mouse_leave = () => {
        hover_ref.current = false
        publish_open()
    }

    const handle_focus = () => {
        focus_ref.current = true
        publish_open()
    }

    const handle_blur = (event: FocusEvent<HTMLSpanElement>) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        focus_ref.current = false
        publish_open()
    }

    const panel_style = coords
        ? { zIndex: z_index, top: coords.top, left: coords.left }
        : { zIndex: z_index, top: 0, left: 0, visibility: "hidden" as const }

    const shift = placement === "bottom" ? "translateY(-4px)" : "translateY(4px)"

    return (
        <span
            ref={set_root_ref}
            className={join_classes("inline-flex", className)}
            onMouseEnter={handle_mouse_enter}
            onMouseLeave={handle_mouse_leave}
            onFocus={handle_focus}
            onBlur={handle_blur}
        >
            {render_trigger(children, open ? tooltip_id : undefined)}
            <Portal container={portal_container}>
                <Transition
                    ref={panel_ref}
                    id={tooltip_id}
                    role="tooltip"
                    show={open}
                    enter_from={{ opacity: 0, transform: shift }}
                    enter_to={{ opacity: 1, transform: "translateY(0)" }}
                    exit_from={{ opacity: 1, transform: "translateY(0)" }}
                    exit_to={{ opacity: 0, transform: shift }}
                    duration={140}
                    easing="ease-out"
                    mount_on_init={false}
                    unmount_on_exit={true}
                    style={panel_style}
                    className="pointer-events-none fixed max-w-56 rounded-lg bg-ui-fill-solid px-2.5 py-1.5 text-left text-xs font-medium leading-snug text-ui-label-inverse shadow-ui-elevated"
                >
                    {content}
                </Transition>
            </Portal>
        </span>
    )
}

export { Tooltip }

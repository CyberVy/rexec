"use client"

import { useId, useLayoutEffect, useRef } from "react"
import { useEscapeKey, useMergedRef } from "../hooks"
import { join_classes } from "../utils"
import { Text } from "../views/Text"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { KeyboardEvent, PointerEvent, ReactNode, Ref } from "react"

export type SheetProps = {
    open: boolean
    on_close?: () => void
    title?: ReactNode
    children?: ReactNode
    z_index?: number
    close_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const DRAG_SLOP_PX = 8
const DRAG_CLOSE_PX = 72
const SNAP_BACK_MS = 180

/**
 * Bottom sheet for arbitrary content, capped near 70dvh.
 * Drag tracking sits on an inner wrapper. The enter/exit slide owns the outer transform,
 * so a downward drag adds to that slide instead of fighting it.
 */
function Sheet({ open, on_close, title, children, z_index = 50, close_label = "Close", className, ref }: SheetProps) {
    const title_id = useId()
    const drag_ref = useRef<HTMLDivElement>(null)
    const set_drag_ref = useMergedRef(drag_ref, ref)
    const drag_origin_y_ref = useRef<number | null>(null)
    const snap_animation_ref = useRef<Animation | null>(null)

    useEscapeKey(open, on_close)

    useLayoutEffect(() => {
        if (!open) return
        snap_animation_ref.current?.cancel()
        snap_animation_ref.current = null
        const node = drag_ref.current
        if (node) node.style.transform = ""
    }, [open])

    const apply_drag_offset = (offset_px: number) => {
        const node = drag_ref.current
        if (!node) return
        node.style.transform = offset_px > 0 ? `translateY(${offset_px}px)` : ""
    }

    const snap_drag_back = (offset_px: number) => {
        const node = drag_ref.current
        if (!node) return

        snap_animation_ref.current?.cancel()
        const animation = node.animate(
            [{ transform: `translateY(${offset_px}px)` }, { transform: "translateY(0px)" }],
            { duration: SNAP_BACK_MS, easing: "ease-out", fill: "both" }
        )
        snap_animation_ref.current = animation
        node.style.transform = ""
        animation.finished
            .then(() => {
                if (snap_animation_ref.current === animation) snap_animation_ref.current = null
                animation.cancel()
            })
            .catch(() => {})
    }

    const handle_grabber_pointer_down = (event: PointerEvent<HTMLButtonElement>) => {
        if (!open || !event.isPrimary || event.button !== 0) return
        snap_animation_ref.current?.cancel()
        snap_animation_ref.current = null
        drag_origin_y_ref.current = event.clientY
        try {
            event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
            // Capture is rejected when the pointer is already gone. The move and up
            // listeners are still on the grabber.
        }
    }

    const handle_grabber_pointer_move = (event: PointerEvent<HTMLButtonElement>) => {
        if (drag_origin_y_ref.current == null) return
        const offset_px = Math.max(0, event.clientY - drag_origin_y_ref.current)
        apply_drag_offset(offset_px)
    }

    const handle_grabber_pointer_up = (event: PointerEvent<HTMLButtonElement>) => {
        if (drag_origin_y_ref.current == null) return
        const offset_px = Math.max(0, event.clientY - drag_origin_y_ref.current)
        drag_origin_y_ref.current = null

        if (offset_px <= DRAG_SLOP_PX) {
            apply_drag_offset(0)
            on_close?.()
            return
        }
        if (offset_px >= DRAG_CLOSE_PX) {
            on_close?.()
            return
        }
        snap_drag_back(offset_px)
    }

    const handle_grabber_key_down = (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.repeat) return
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        apply_drag_offset(0)
        on_close?.()
    }

    return (
        <Portal>
            <Transition
                show={open}
                enter_from={{ opacity: 0 }}
                enter_to={{ opacity: 1 }}
                exit_from={{ opacity: 1 }}
                exit_to={{ opacity: 0 }}
                duration={250}
                easing="ease-out"
                unmount_on_exit={true}
                style={{ zIndex: z_index }}
                className="fixed inset-0 bg-ui-backdrop backdrop-blur-xs"
            >
                <button
                    type="button"
                    aria-label={close_label}
                    tabIndex={-1}
                    className="block h-full w-full"
                    onClick={open ? on_close : undefined}
                />
            </Transition>

            <Transition
                show={open}
                enter_from={{ transform: "translateY(100%)" }}
                enter_to={{ transform: "translateY(0)" }}
                exit_from={{ transform: "translateY(0)" }}
                exit_to={{ transform: "translateY(100%)" }}
                duration={250}
                easing="ease-out"
                mount_on_init={false}
                unmount_on_exit={true}
                style={{ zIndex: z_index + 1 }}
                className="pointer-events-none fixed inset-x-0 bottom-0"
            >
                <div
                    ref={set_drag_ref}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={title != null ? title_id : undefined}
                    aria-label={title != null ? undefined : "Sheet"}
                    className={join_classes(
                        "pointer-events-auto flex max-h-[70dvh] w-full flex-col overflow-hidden rounded-t-3xl border-x border-t border-ui-border bg-ui-surface-sheet text-ui-label shadow-2xl",
                        className
                    )}
                >
                    <button
                        type="button"
                        aria-label={close_label}
                        className="flex min-h-11 w-full shrink-0 touch-none items-center justify-center select-none"
                        onPointerDown={handle_grabber_pointer_down}
                        onPointerMove={handle_grabber_pointer_move}
                        onPointerUp={handle_grabber_pointer_up}
                        onPointerCancel={handle_grabber_pointer_up}
                        onKeyDown={handle_grabber_key_down}
                    >
                        <span aria-hidden="true" className="h-1 w-10 rounded-full bg-ui-fill-strong" />
                    </button>

                    {title != null && (
                        <div id={title_id} className="shrink-0 px-4 pb-2 text-center">
                            <Text as="div" variant="headline">
                                {title}
                            </Text>
                        </div>
                    )}

                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
                        {children}
                    </div>
                </div>
            </Transition>
        </Portal>
    )
}

export { Sheet }

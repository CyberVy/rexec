"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { create_swipe_gesture, is_in_browser, is_virtual_keyboard_open } from "@/infra"
import { useEscapeKey, useMergedRef } from "../hooks"
import { join_classes } from "../utils"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { SwipeDirection, SwipeEndResult } from "@/infra/gestures"
import type { ReactNode, Ref } from "react"
import type { TransitionStyle } from "./Transition"

const IS_IN_BROWSER = typeof window !== "undefined" && is_in_browser()
const DEFAULT_ENTER_FROM: TransitionStyle = { transform: "translateY(100vh)" }
const DEFAULT_ENTER_TO: TransitionStyle = { transform: "translateY(0)" }
const RELEASE_DURATION_MS = 300
const RELEASE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)"
const RELEASE_TRANSITION_CSS = `transform ${RELEASE_DURATION_MS}ms ${RELEASE_EASING}`
const RELEASE_FALLBACK_BUFFER_MS = 80
const DISMISS_FALLBACK_RESET_MS = 100

export type FullscreenSheetSwipeClose = boolean | "left" | "right" | "both"

type SwipeCloseMode = "none" | "left" | "right" | "both"

export type FullscreenSheetProps = {
    open: boolean
    on_close?: () => void
    enable_escape?: boolean
    swipe_to_close?: FullscreenSheetSwipeClose
    safe_inset?: boolean
    top_clearance?: boolean
    unmount_on_exit?: boolean
    z_index?: number
    duration?: number
    easing?: string
    enter_from?: TransitionStyle
    enter_to?: TransitionStyle
    exit_from?: TransitionStyle
    exit_to?: TransitionStyle
    className?: string
    children?: ReactNode
    ref?: Ref<HTMLDivElement>
}

function resolve_swipe_close_mode(swipe_to_close: FullscreenSheetSwipeClose): SwipeCloseMode {
    if (swipe_to_close === false) return "none"
    if (swipe_to_close === true) return "right"
    return swipe_to_close
}

function is_direction_allowed(mode: SwipeCloseMode, direction: SwipeDirection): boolean {
    if (mode === "none") return false
    if (mode === "both") return true
    return mode === direction
}

function clamp_drag_x(mode: SwipeCloseMode, raw_dx: number, width: number): number {
    if (mode === "right") return Math.max(0, Math.min(width, raw_dx))
    if (mode === "left") return Math.min(0, Math.max(-width, raw_dx))
    if (mode === "both") return Math.max(-width, Math.min(width, raw_dx))
    return 0
}

function read_translate_x(node: HTMLElement): number {
    const transform = getComputedStyle(node).transform
    if (!transform || transform === "none") return 0
    return new DOMMatrix(transform).m41
}

function is_editable_target(target: EventTarget | null): boolean {
    const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
    if (!element) return false
    const editable = element.closest("input, textarea, select, [contenteditable]")
    if (!editable) return false
    if (editable.hasAttribute("contenteditable") && editable.getAttribute("contenteditable") === "false") {
        return false
    }
    return true
}

function has_active_text_selection(): boolean {
    if (typeof window === "undefined") return false
    const selection = window.getSelection()
    return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0)
}

function has_horizontal_scroll_ancestor(
    target: EventTarget | null,
    boundary: HTMLElement,
    direction: SwipeDirection
): boolean {
    let current = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
    while (current && current !== boundary) {
        if (current.scrollWidth > current.clientWidth + 1) {
            const overflow_x = getComputedStyle(current).overflowX
            if (overflow_x === "auto" || overflow_x === "scroll") {
                if (direction === "right" && current.scrollLeft > 0) return true
                if (direction === "left" && current.scrollLeft + current.clientWidth < current.scrollWidth - 1) {
                    return true
                }
            }
        }
        current = current.parentElement
    }
    return false
}

/**
 * Full-viewport sheet presentation with portal hosting, enter/exit transitions,
 * Escape and horizontal swipe dismissal, and iOS standalone/browser viewport height handling.
 */
function FullscreenSheet({
    open,
    on_close,
    enable_escape = true,
    swipe_to_close = "right",
    safe_inset = false,
    top_clearance = true,
    unmount_on_exit = true,
    z_index = 50,
    duration = RELEASE_DURATION_MS,
    easing = RELEASE_EASING,
    enter_from = DEFAULT_ENTER_FROM,
    enter_to = DEFAULT_ENTER_TO,
    exit_from,
    exit_to,
    className,
    children,
    ref
}: FullscreenSheetProps) {
    const swipe_mode = resolve_swipe_close_mode(swipe_to_close)
    const sheet_ref = useRef<HTMLDivElement | null>(null)
    const cleanup_transition_ref = useRef<(() => void) | null>(null)
    const base_dx_ref = useRef(0)
    const current_dx_ref = useRef(0)
    const drag_width_ref = useRef(0)
    const is_dismissing_ref = useRef(false)

    const [skip_exit_transition, set_skip_exit_transition] = useState(false)
    const [prev_open, set_prev_open] = useState(open)
    if (open !== prev_open) {
        set_prev_open(open)
        if (open && skip_exit_transition) {
            set_skip_exit_transition(false)
        }
    }

    const latest_props_ref = useRef({
        open,
        on_close,
        swipe_mode
    })

    useLayoutEffect(() => {
        latest_props_ref.current = {
            open,
            on_close,
            swipe_mode
        }
    })

    const run_release_transition = useCallback(
        (node: HTMLDivElement, from_dx: number, target_dx: number, on_complete: () => void) => {
            cleanup_transition_ref.current?.()

            if (Math.abs(from_dx - target_dx) < 0.5) {
                node.style.transition = ""
                node.style.transform = target_dx === 0 ? "" : `translate3d(${target_dx}px, 0, 0)`
                on_complete()
                return
            }

            // Flush from_dx as the before-change style so same-frame touchmove+touchend never skips transition.
            node.style.transition = "none"
            node.style.transform = `translate3d(${from_dx}px, 0, 0)`
            void node.offsetWidth

            let settled = false
            const finish = () => {
                if (settled) return
                settled = true
                cleanup()
                node.style.transition = ""
                node.style.transform = target_dx === 0 ? "" : `translate3d(${target_dx}px, 0, 0)`
                on_complete()
            }

            const on_transition_end = (event: TransitionEvent) => {
                if (event.target !== node || event.propertyName !== "transform") return
                finish()
            }

            const fallback_timer = window.setTimeout(finish, RELEASE_DURATION_MS + RELEASE_FALLBACK_BUFFER_MS)
            const cleanup = () => {
                window.clearTimeout(fallback_timer)
                node.removeEventListener("transitionend", on_transition_end)
                if (cleanup_transition_ref.current === cleanup) {
                    cleanup_transition_ref.current = null
                }
            }

            cleanup_transition_ref.current = cleanup
            node.addEventListener("transitionend", on_transition_end)

            node.style.transition = RELEASE_TRANSITION_CSS
            node.style.transform = `translate3d(${target_dx}px, 0, 0)`
        },
        []
    )

    useLayoutEffect(() => {
        if (!open) return
        is_dismissing_ref.current = false
        base_dx_ref.current = 0
        current_dx_ref.current = 0
        cleanup_transition_ref.current?.()
        const node = sheet_ref.current
        if (node) {
            node.style.transition = ""
            node.style.transform = ""
        }
    }, [open])

    useEffect(() => {
        if (!skip_exit_transition || !open) return
        const timer = window.setTimeout(() => {
            is_dismissing_ref.current = false
            base_dx_ref.current = 0
            current_dx_ref.current = 0
            set_skip_exit_transition(false)
            const node = sheet_ref.current
            if (!node) return
            run_release_transition(node, read_translate_x(node), 0, () => {})
        }, DISMISS_FALLBACK_RESET_MS)
        return () => window.clearTimeout(timer)
    }, [skip_exit_transition, open, run_release_transition])

    useEscapeKey(open && enable_escape, on_close)

    const bind_swipe = useCallback(
        (node: HTMLDivElement | null) => {
            sheet_ref.current = node
            if (!node) return

            const snap_back = (from_dx: number) => {
                current_dx_ref.current = 0
                base_dx_ref.current = 0
                run_release_transition(node, from_dx, 0, () => {})
            }

            const complete_dismiss = (from_dx: number, result: SwipeEndResult) => {
                const width = drag_width_ref.current || node.clientWidth || window.innerWidth
                const target_x = result.direction === "right" ? width : -width

                is_dismissing_ref.current = true
                base_dx_ref.current = 0
                current_dx_ref.current = target_x

                run_release_transition(node, from_dx, target_x, () => {
                    set_skip_exit_transition(true)
                    latest_props_ref.current.on_close?.()
                })
            }

            const swipe_gesture = create_swipe_gesture({
                enabled: (direction, event) => {
                    const { open: is_open, on_close: close_handler, swipe_mode: mode } = latest_props_ref.current
                    if (!is_open || !close_handler || is_dismissing_ref.current) return false
                    if (!is_direction_allowed(mode, direction)) return false
                    if (is_virtual_keyboard_open()) return false
                    if (is_editable_target(event.target)) return false
                    if (has_active_text_selection()) return false
                    if (has_horizontal_scroll_ancestor(event.target, node, direction)) return false
                    return true
                },
                on_start: () => {
                    drag_width_ref.current = node.clientWidth || window.innerWidth
                    if (cleanup_transition_ref.current) {
                        base_dx_ref.current = read_translate_x(node)
                        cleanup_transition_ref.current()
                    } else {
                        base_dx_ref.current = 0
                    }
                    node.style.transition = "none"
                    current_dx_ref.current = base_dx_ref.current
                    node.style.transform = `translate3d(${base_dx_ref.current}px, 0, 0)`
                    return true
                },
                on_move: (diff_x) => {
                    if (is_dismissing_ref.current) return
                    const { swipe_mode: mode } = latest_props_ref.current
                    const width = drag_width_ref.current || node.clientWidth || window.innerWidth
                    const clamped_dx = clamp_drag_x(mode, base_dx_ref.current + diff_x, width)
                    current_dx_ref.current = clamped_dx
                    node.style.transform = `translate3d(${clamped_dx}px, 0, 0)`
                },
                on_end: (result) => {
                    if (is_dismissing_ref.current) return
                    const { swipe_mode: mode } = latest_props_ref.current
                    const width = drag_width_ref.current || node.clientWidth || window.innerWidth
                    const visual_dx = current_dx_ref.current
                    const final_dx = clamp_drag_x(mode, base_dx_ref.current + result.diff_x, width)
                    const matches_direction =
                        (result.direction === "right" && final_dx > 0) || (result.direction === "left" && final_dx < 0)
                    const should_dismiss =
                        result.should_complete && is_direction_allowed(mode, result.direction) && matches_direction

                    if (should_dismiss) {
                        complete_dismiss(visual_dx, result)
                        return
                    }
                    snap_back(visual_dx)
                },
                stop_propagation: true,
                prevent_default: true
            })

            const unbind_swipe = swipe_gesture.bind(node)

            return () => {
                unbind_swipe()
                cleanup_transition_ref.current?.()
                if (sheet_ref.current === node) {
                    sheet_ref.current = null
                }
            }
        },
        [run_release_transition]
    )

    const set_sheet_ref = useMergedRef(bind_swipe, ref)

    return (
        <Portal>
            <Transition
                show={open}
                enter_from={enter_from}
                enter_to={enter_to}
                exit_from={exit_from}
                exit_to={exit_to}
                duration={skip_exit_transition ? 0 : duration}
                easing={easing}
                mount_on_init={false}
                unmount_on_exit={unmount_on_exit}
                style={{ zIndex: z_index }}
                className="fixed inset-0"
            >
                <div
                    ref={set_sheet_ref}
                    role="dialog"
                    aria-modal="true"
                    className={join_classes(
                        "relative w-full h-screen overflow-hidden overscroll-none",
                        // Keep 100vh as baseline in iOS containers without browser chrome (e.g. standalone/PWA).
                        IS_IN_BROWSER && "supports-[height:100dvh]:h-dvh",
                        "bg-ui-surface-fullscreen text-ui-label backdrop-blur-2xl",
                        safe_inset
                            ? top_clearance
                                ? "safe-inset"
                                : "pt-[max(var(--ui-safe-top),10px)] pb-[max(var(--ui-safe-bottom),10px)] pl-[max(var(--ui-safe-left),10px)] pr-[max(var(--ui-safe-right),10px)]"
                            : top_clearance
                              ? "pt-[calc(var(--ui-safe-top)+var(--ui-top-clearance))]"
                              : "pt-ui-safe-top",
                        className
                    )}
                >
                    {children}
                </div>
            </Transition>
        </Portal>
    )
}

export { FullscreenSheet }

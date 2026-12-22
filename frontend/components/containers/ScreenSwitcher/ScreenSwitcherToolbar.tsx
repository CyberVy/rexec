"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ios_uikit } from "@/infra"
import { useController, useNativeSurface } from "../../hooks"
import { HapticContainer, trigger_non_ios_haptic } from "../../feedback/HapticContainer"
import { join_classes } from "../../utils"
import { BottomToolbarSpring } from "./bottom_toolbar_spring"
import {
    normalize_toolbar_color,
    resolve_host_status,
    resolve_toolbar_color_override,
    screen_switcher_controller
} from "./ScreenSwitcherController"
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react"
import type { UIKitEasing, UIKitNodeStyle, UIKitTransition, UIKitViewportPlacement } from "@/infra"
import type {
    ResolvedToolbarColor,
    ScreenSwitcherItem,
    ScreenSwitcherToolbarProps,
    ToolbarColor,
    ToolbarLayout
} from "./types"
import styles from "./ScreenSwitcherToolbar.module.css"

const TOOLBAR_TRANSITION_EASING: UIKitEasing = [0.4, 0, 0.2, 1]
const TOOLBAR_TRANSITION_DURATION = 0.3
const TOOLBAR_TRANSITION: UIKitTransition = {
    duration: TOOLBAR_TRANSITION_DURATION,
    easing: TOOLBAR_TRANSITION_EASING
}
const BOTTOM_ITEM_WIDTH = 64
const BOTTOM_CHROME_WIDTH = 28
const BOTTOM_PILL_HEIGHT = 61
const BOTTOM_SHELL_INSET = 4
const BOTTOM_INSET = 22.5
const TOP_PILL_HEIGHT = 38
const TOP_BASE_INSET = 12
const TOP_SAFE_AREA_EXTRA_INSET = 12
const SCRUB_DRAG_THRESHOLD_PX = 6
const SCRUB_MAX_EDGE_OVERSHOOT_PX = 6
const SCRUB_EDGE_RESISTANCE = 0.22

interface ScrubGestureSession {
    pointer_id: number
    start_x: number
    start_scroll_y: number
    track_center_x: number
    track_width: number
    track_left: number
    track_right: number
    track_top: number
    track_bottom: number
    cell_width: number
    max_x: number
    grab_offset_x: number
    is_dragging: boolean
    current_target_index: number
    cleanup_listeners: () => void
}

function clamp_index(index: number, count: number): number {
    if (count <= 0) return -1
    return Math.max(0, Math.min(count - 1, index))
}

function client_x_to_track_x(client_x: number, track_center_x: number, track_width: number, scale_x: number): number {
    return (client_x - track_center_x) / scale_x + track_width / 2
}

function apply_edge_resistance(value: number, min: number, max: number): number {
    if (value < min) {
        return min - Math.min(SCRUB_MAX_EDGE_OVERSHOOT_PX, (min - value) * SCRUB_EDGE_RESISTANCE)
    }
    if (value > max) {
        return max + Math.min(SCRUB_MAX_EDGE_OVERSHOOT_PX, (value - max) * SCRUB_EDGE_RESISTANCE)
    }
    return value
}

function trigger_selection_haptic(): void {
    if (!ios_uikit.haptic("selection")) {
        trigger_non_ios_haptic()
    }
}

function stop_touch_propagation(event: TouchEvent): void {
    event.stopPropagation()
}

function stop_touch_end_and_click(event: TouchEvent): void {
    event.stopPropagation()
    if (event.cancelable) {
        event.preventDefault()
    }
}

function attach_touch_bubble_guard(
    node: HTMLDivElement | null,
    suppress_synthetic_click = false
): (() => void) | undefined {
    if (!node) return
    const handle_touch_end = suppress_synthetic_click ? stop_touch_end_and_click : stop_touch_propagation
    node.addEventListener("touchstart", stop_touch_propagation, { passive: true })
    node.addEventListener("touchmove", stop_touch_propagation, { passive: true })
    node.addEventListener("touchend", handle_touch_end, { passive: !suppress_synthetic_click })
    node.addEventListener("touchcancel", stop_touch_propagation, { passive: true })
    return () => {
        node.removeEventListener("touchstart", stop_touch_propagation)
        node.removeEventListener("touchmove", stop_touch_propagation)
        node.removeEventListener("touchend", handle_touch_end)
        node.removeEventListener("touchcancel", stop_touch_propagation)
    }
}

/** UIKit dynamic label color: black in light mode, white in dark mode (replaces the default system blue). */
const NATIVE_TAB_BAR_DEFAULT_TINT_COLOR = "label"

function is_native_toolbar_available(layout: ToolbarLayout): boolean {
    if (layout === "top-floating") {
        return ios_uikit.has_liquid_glass() && ios_uikit.views.supports("segmented_control")
    }
    return ios_uikit.views.supports("tab_bar")
}

function get_tab_active_appearance(
    is_active: boolean,
    active_color: ResolvedToolbarColor | null
): { style: CSSProperties | undefined; text_class: string } {
    if (!is_active) {
        return { style: undefined, text_class: "text-ui-label-secondary" }
    }
    if (!active_color) {
        return { style: undefined, text_class: "text-ui-label-strong" }
    }
    return {
        style: {
            "--screenswitcher-active-light": active_color.light,
            "--screenswitcher-active-dark": active_color.dark
        } as CSSProperties,
        text_class: "text-(--screenswitcher-active-light) dark:text-(--screenswitcher-active-dark)"
    }
}

/**
 * Isolated controller subscriber for web and iOS native toolbars.
 * Keeping this subscription out of ScreenSwitcher ensures toolbar preview/visibility
 * changes during Step 3-5 never trigger panel tree re-renders.
 */
export function ScreenSwitcherToolbarHost<T extends string>({
    switcher_id,
    host_switcher_id,
    host_screen_id,
    screens,
    active_screen_id,
    toolbar_layout,
    toolbar_suppressed,
    active_color,
    on_screen_select
}: {
    switcher_id: string
    host_switcher_id: string | null
    host_screen_id: string | null
    screens: ScreenSwitcherItem<T>[]
    active_screen_id: T
    toolbar_layout: ToolbarLayout
    toolbar_suppressed: boolean
    active_color?: ToolbarColor
    on_screen_select: (screen_id: T) => boolean
}) {
    const host_status_key = useController(screen_switcher_controller, {
        events: "change",
        selector: (state) => {
            if (host_switcher_id === null) return "100"
            const status = resolve_host_status(state, host_switcher_id, host_screen_id)
            return `${status.is_host_visible ? 1 : 0}${status.is_host_transitioning ? 1 : 0}${status.is_host_animated ? 1 : 0}`
        },
        server_snapshot: "100"
    })
    const is_host_visible = host_status_key[0] === "1"
    const is_host_transitioning = host_status_key[1] === "1"
    const is_host_animated = host_status_key[2] === "1"

    const preview_screen_id = useController(screen_switcher_controller, {
        events: "change",
        selector: (state) => (state.instances[switcher_id]?.preview_screen_id as T | null) ?? null,
        server_snapshot: null
    })
    const is_interactive = useController(screen_switcher_controller, {
        events: "change",
        selector: (state) => state.active_transition_switcher_id === null,
        server_snapshot: true
    })
    const is_controller_toolbar_hidden = useController(screen_switcher_controller, {
        events: "change",
        selector: (state) => state.is_toolbar_hidden,
        server_snapshot: false
    })

    const visual_active_screen_id = preview_screen_id ?? active_screen_id
    const visual_active_screen = screens.find((screen) => screen.id === visual_active_screen_id)

    const color_override = useController(screen_switcher_controller, {
        events: "change",
        selector: (state) => resolve_toolbar_color_override(state, switcher_id, visual_active_screen_id),
        server_snapshot: null
    })

    const is_visible = !visual_active_screen?.hide_toolbar && !is_controller_toolbar_hidden
    const resolved_active_color =
        color_override ??
        normalize_toolbar_color(visual_active_screen?.active_color) ??
        normalize_toolbar_color(active_color) ??
        null

    const native_toolbar_active = is_native_toolbar_available(toolbar_layout)
    const native_enabled = native_toolbar_active && !toolbar_suppressed
    const is_top = toolbar_layout === "top-floating"
    const should_show = is_host_visible && is_visible && screens.length > 0

    // Animate visibility changes triggered by hide/show or host swipes;
    // keep initial mounts and instant host tab taps non-animated.
    const [transition_state, set_transition_state] = useState({
        is_host_visible,
        is_visible,
        animate: false
    })
    if (transition_state.is_host_visible !== is_host_visible || transition_state.is_visible !== is_visible) {
        const is_visible_changed = transition_state.is_visible !== is_visible
        set_transition_state({
            is_host_visible,
            is_visible,
            animate: is_visible_changed || is_host_transitioning || is_host_animated
        })
    }

    const hidden_transform = { x: 0, y: is_top ? -80 : 80, scale: 0.9 }
    const native_style: UIKitNodeStyle = {
        opacity: should_show ? 1 : 0,
        interactive: should_show && is_interactive,
        z_index: 50,
        transform: should_show ? { x: 0, y: 0, scale: 1 } : hidden_transform
    }

    const native_placement: UIKitViewportPlacement = is_top
        ? {
              anchor: "top-center",
              insets: { top: TOP_BASE_INSET },
              safe_area: { top: TOP_SAFE_AREA_EXTRA_INSET },
              size: { height: TOP_PILL_HEIGHT }
          }
        : {
              anchor: "bottom-center",
              insets: { bottom: BOTTOM_INSET },
              size: {
                  width: Math.max(screens.length, 1) * BOTTOM_ITEM_WIDTH + BOTTOM_CHROME_WIDTH,
                  height: BOTTOM_PILL_HEIGHT
              }
          }

    const native_items = screens.map((screen) => ({
        id: screen.id,
        label: screen.label ?? "",
        icon: screen.native_icon ?? ""
    }))

    const native_props = is_top
        ? {
              items: native_items,
              active_id: visual_active_screen_id,
              active_color: resolved_active_color
          }
        : {
              items: native_items,
              active_id: visual_active_screen_id,
              tint_color: resolved_active_color ?? NATIVE_TAB_BAR_DEFAULT_TINT_COLOR
          }

    useNativeSurface({
        id: `screen_switcher_toolbar:${toolbar_layout}:${switcher_id}`,
        kind: is_top ? "segmented_control" : "tab_bar",
        enabled: native_enabled,
        space: "viewport",
        placement: native_placement,
        size_mode: is_top ? "intrinsic-width" : "exact",
        style: native_style,
        transition: transition_state.animate ? TOOLBAR_TRANSITION : undefined,
        enter_transition: null,
        props: native_props,
        on_event: (event) => {
            if (event.type !== "select" || !event.payload.id) return
            return on_screen_select(event.payload.id as T)
        }
    })

    if (native_toolbar_active || toolbar_suppressed) return null

    return (
        <ScreenSwitcherToolbar
            screens={screens}
            active_screen_id={visual_active_screen_id}
            toolbar_layout={toolbar_layout}
            visible={is_visible}
            interactive={is_interactive}
            active_color={resolved_active_color}
            on_screen_select={on_screen_select}
        />
    )
}

/** Presentation only; ScreenSwitcherToolbarHost owns reactive controller state. */
export function ScreenSwitcherToolbar<T extends string>(props: ScreenSwitcherToolbarProps<T>) {
    if (props.toolbar_layout === "bottom-floating") {
        return <BottomFloatingToolbar {...props} />
    }

    return <TopFloatingToolbar {...props} />
}

function BottomFloatingToolbar<T extends string>({
    screens,
    active_screen_id,
    visible,
    interactive,
    active_color,
    on_screen_select
}: ScreenSwitcherToolbarProps<T>) {
    const [preview_index, set_preview_index] = useState<number | null>(null)

    const active_index = screens.findIndex((screen) => screen.id === active_screen_id)
    const visual_index = preview_index ?? active_index
    const tab_count = screens.length

    const shell_ref = useRef<HTMLDivElement | null>(null)
    const track_ref = useRef<HTMLDivElement | null>(null)
    const spring_ref = useRef<BottomToolbarSpring | null>(null)
    const gesture_ref = useRef<ScrubGestureSession | null>(null)
    const cancel_commit_ref = useRef<(() => void) | null>(null)
    const last_layout_ref = useRef({ visual_index, tab_count })
    const latest_ref = useRef({ screens, active_screen_id, active_index, on_screen_select })

    const cancel_pending_commit = () => {
        cancel_commit_ref.current?.()
        cancel_commit_ref.current = null
    }

    const commit_screen_select = (screen_id: T) => {
        cancel_pending_commit()
        let committed = false
        const cancel = get_spring().when_motion_committed(() => {
            committed = true
            cancel_commit_ref.current = null
            set_preview_index(null)
            const { active_screen_id: current_active_screen_id, on_screen_select: select_screen } = latest_ref.current
            if (screen_id === current_active_screen_id) return
            select_screen(screen_id)
        })
        if (!committed) {
            cancel_commit_ref.current = cancel
        }
    }

    const measure_cell_width = (): number => {
        const track_el = track_ref.current
        const count = latest_ref.current.screens.length
        if (!track_el || count <= 0) return 0
        const width = track_el.offsetWidth || track_el.getBoundingClientRect().width
        return width > 0 ? width / count : 0
    }

    const get_spring = (): BottomToolbarSpring => {
        if (!spring_ref.current) {
            spring_ref.current = new BottomToolbarSpring(measure_cell_width)
        }
        return spring_ref.current
    }

    const take_active_gesture = (pointer_id?: number): ScrubGestureSession | null => {
        const gesture = gesture_ref.current
        if (!gesture) return null
        if (pointer_id !== undefined && gesture.pointer_id !== pointer_id) return null

        gesture_ref.current = null
        gesture.cleanup_listeners()

        const track_el = track_ref.current
        if (track_el?.hasPointerCapture(gesture.pointer_id)) {
            track_el.releasePointerCapture(gesture.pointer_id)
        }
        return gesture
    }

    const cancel_gesture = () => {
        cancel_pending_commit()

        const gesture = take_active_gesture()
        if (!gesture) {
            set_preview_index(null)
            return
        }

        set_preview_index(null)
        const spring = get_spring()
        spring.release_lift()

        const cell_width = measure_cell_width()
        const current_active_index = latest_ref.current.active_index
        if (cell_width > 0 && current_active_index >= 0) {
            spring.spring_to(current_active_index * cell_width, "snap", undefined, cell_width)
        } else {
            spring.stop(true, true)
        }
    }

    const finish_gesture = (
        pointer_id: number,
        should_commit: boolean,
        timestamp: number,
        release_client_x?: number,
        release_client_y?: number,
        pointer_type?: string
    ) => {
        const gesture = take_active_gesture(pointer_id)
        if (!gesture) return

        const {
            screens: current_screens,
            active_screen_id: current_active_screen_id,
            active_index: current_active_index
        } = latest_ref.current

        const spring = get_spring()
        let within_tap_release_zone = true
        if (!gesture.is_dragging && release_client_x !== undefined && release_client_y !== undefined) {
            const inside_track =
                release_client_x >= gesture.track_left &&
                release_client_x <= gesture.track_right &&
                release_client_y >= gesture.track_top &&
                release_client_y <= gesture.track_bottom
            if (!inside_track) {
                within_tap_release_zone = false
            } else if (pointer_type === "mouse") {
                const local_x = client_x_to_track_x(
                    release_client_x,
                    gesture.track_center_x,
                    gesture.track_width,
                    spring.get_shell_scale_x()
                )
                within_tap_release_zone =
                    clamp_index(Math.floor(local_x / gesture.cell_width), current_screens.length) ===
                    gesture.current_target_index
            }
        }

        const did_scroll_during_tap = !gesture.is_dragging && Math.abs(window.scrollY - gesture.start_scroll_y) > 0.5
        const commit_intent =
            should_commit &&
            within_tap_release_zone &&
            !did_scroll_during_tap &&
            screen_switcher_controller.can_switch()
        const target_index = commit_intent ? gesture.current_target_index : current_active_index
        const target_screen = target_index >= 0 ? current_screens[target_index] : undefined
        const will_switch = commit_intent && Boolean(target_screen && target_screen.id !== current_active_screen_id)

        spring.release_lift(should_commit ? timestamp : undefined)

        if (will_switch && target_screen) {
            if (gesture.is_dragging) {
                spring.spring_to(target_index * gesture.cell_width, "snap", undefined, gesture.cell_width)
            } else {
                trigger_selection_haptic()
            }
            commit_screen_select(target_screen.id)
            return
        }

        set_preview_index(null)
        if (gesture.is_dragging) {
            if (current_active_index >= 0) {
                spring.spring_to(current_active_index * gesture.cell_width, "snap", undefined, gesture.cell_width)
            } else {
                spring.stop(true, true)
            }
        }
    }

    useLayoutEffect(() => {
        latest_ref.current = { screens, active_screen_id, active_index, on_screen_select }
    })

    // Single owner for discrete slot transitions (press-down glide, external screen switches,
    // cancelled/blocked press bounce-back). Tracks visual_index so committing a previewed tab
    // on long-press release (visual_index unchanged) never replays the slide animation.
    useLayoutEffect(() => {
        const prev = last_layout_ref.current
        last_layout_ref.current = { visual_index, tab_count }

        if (prev.tab_count !== tab_count) {
            cancel_gesture()
            const spring = get_spring()
            spring.stop(true, true)
            spring.targets.item_contents.length = tab_count
            return
        }

        if (prev.visual_index === visual_index || prev.visual_index < 0 || visual_index < 0) return
        if (gesture_ref.current?.is_dragging) return

        const cell_width = measure_cell_width()
        if (cell_width <= 0) return

        get_spring().spring_to(visual_index * cell_width, "snap", prev.visual_index * cell_width, cell_width)
    }, [visual_index, tab_count])

    useEffect(() => {
        if (!interactive || !visible) {
            cancel_gesture()
        }
    }, [interactive, visible])

    useEffect(() => {
        const shell_el = shell_ref.current
        get_spring().targets.shell = shell_el
        const cleanup_touch_guard = attach_touch_bubble_guard(shell_el, true)
        return () => {
            cleanup_touch_guard?.()
            cancel_pending_commit()
            take_active_gesture()
            if (spring_ref.current) {
                spring_ref.current.targets.shell = null
                spring_ref.current.dispose()
            }
        }
    }, [])

    const handle_pointer_down = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!interactive || !visible || tab_count === 0 || !screen_switcher_controller.can_switch()) return
        if (event.pointerType === "mouse" && event.button !== 0) return
        if (gesture_ref.current !== null) return

        cancel_pending_commit()

        const track_el = track_ref.current
        if (!track_el) return

        const rect = track_el.getBoundingClientRect()
        const track_width = track_el.offsetWidth || rect.width
        if (track_width <= 0 || rect.width <= 0) return

        const track_center_x = rect.left + rect.width / 2
        const current_scale_x = rect.width / track_width
        const cell_width = track_width / tab_count
        const local_x = client_x_to_track_x(event.clientX, track_center_x, track_width, current_scale_x)
        const hit_index = clamp_index(Math.floor(local_x / cell_width), tab_count)
        if (hit_index < 0) return

        const started_on_visual = hit_index === visual_index && visual_index >= 0
        const current_slot_x = Math.max(0, visual_index) * cell_width

        const on_window_pointer_up = (window_event: PointerEvent) => {
            finish_gesture(
                window_event.pointerId,
                true,
                window_event.timeStamp,
                window_event.clientX,
                window_event.clientY,
                window_event.pointerType
            )
        }
        const on_window_pointer_cancel = (window_event: PointerEvent) => {
            finish_gesture(window_event.pointerId, false, window_event.timeStamp)
        }
        window.addEventListener("pointerup", on_window_pointer_up)
        window.addEventListener("pointercancel", on_window_pointer_cancel)

        gesture_ref.current = {
            pointer_id: event.pointerId,
            start_x: event.clientX,
            start_scroll_y: window.scrollY,
            track_center_x,
            track_width,
            track_left: rect.left,
            track_right: rect.right,
            track_top: rect.top,
            track_bottom: rect.bottom,
            cell_width,
            max_x: Math.max(0, (tab_count - 1) * cell_width),
            grab_offset_x: started_on_visual ? local_x - current_slot_x : cell_width / 2,
            is_dragging: false,
            current_target_index: hit_index,
            cleanup_listeners: () => {
                window.removeEventListener("pointerup", on_window_pointer_up)
                window.removeEventListener("pointercancel", on_window_pointer_cancel)
            }
        }

        // Immediately lift and preview the pressed tab on touch/pointer down;
        // useLayoutEffect glides the indicator smoothly via the 1D spring before paint.
        get_spring().begin_lift(event.timeStamp, cell_width, current_slot_x)
        set_preview_index(hit_index)
    }

    const handle_pointer_move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const gesture = gesture_ref.current
        if (!gesture || gesture.pointer_id !== event.pointerId) return

        if (!gesture.is_dragging) {
            if (Math.abs(event.clientX - gesture.start_x) < SCRUB_DRAG_THRESHOLD_PX) return

            gesture.is_dragging = true
            const track_el = track_ref.current
            if (track_el && !track_el.hasPointerCapture(event.pointerId)) {
                try {
                    track_el.setPointerCapture(event.pointerId)
                } catch {
                    // Pointer capture may fail if pointer already lifted; window listeners remain active.
                }
            }
        }

        const spring = get_spring()
        const local_x = client_x_to_track_x(
            event.clientX,
            gesture.track_center_x,
            gesture.track_width,
            spring.get_shell_scale_x()
        )
        const raw_x = local_x - gesture.grab_offset_x
        const resisted_x = apply_edge_resistance(raw_x, 0, gesture.max_x)
        spring.spring_to(resisted_x, "drag", gesture.current_target_index * gesture.cell_width, gesture.cell_width)

        const pill_center_x = raw_x + gesture.cell_width / 2
        const next_index = clamp_index(Math.floor(pill_center_x / gesture.cell_width), tab_count)
        if (next_index >= 0 && next_index !== gesture.current_target_index) {
            gesture.current_target_index = next_index
            set_preview_index(next_index)
            trigger_selection_haptic()
        }
    }

    const handle_pointer_up = (event: ReactPointerEvent<HTMLDivElement>) => {
        finish_gesture(event.pointerId, true, event.timeStamp, event.clientX, event.clientY, event.pointerType)
    }

    const handle_pointer_cancel = (event: ReactPointerEvent<HTMLDivElement>) => {
        finish_gesture(event.pointerId, false, event.timeStamp)
    }

    const bottom_pill_width = Math.max(tab_count, 1) * BOTTOM_ITEM_WIDTH + BOTTOM_CHROME_WIDTH
    const track_style = {
        "--tab-count": Math.max(tab_count, 1),
        "--active-index": Math.max(visual_index, 0),
        "--bottom-track-width": `${bottom_pill_width - BOTTOM_SHELL_INSET * 2}px`,
        "--bottom-track-height": `${BOTTOM_PILL_HEIGHT - BOTTOM_SHELL_INSET * 2}px`
    } as CSSProperties

    return (
        <div
            ref={shell_ref}
            className={join_classes(
                styles["bottom-toolbar-offset"],
                "fixed left-1/2 -translate-x-1/2 z-50 flex items-center",
                "p-0.75 rounded-full touch-none origin-center will-change-[transform,scale]",
                "transition-[transform,opacity] duration-300 ease-in-out",
                styles["bottom-toolbar-shell"],
                !visible && "transform-[translate(0%,150%)_scale(0.9)] opacity-0 pointer-events-none"
            )}
        >
            <div
                ref={track_ref}
                style={track_style}
                className={join_classes(
                    "relative z-1 rounded-[inherit] touch-none select-none",
                    styles["bottom-toolbar-track"]
                )}
                onPointerDown={handle_pointer_down}
                onPointerMove={handle_pointer_move}
                onPointerUp={handle_pointer_up}
                onPointerCancel={handle_pointer_cancel}
                onContextMenu={(event) => event.preventDefault()}
            >
                <div
                    ref={(node) => {
                        get_spring().targets.indicator = node
                    }}
                    aria-hidden="true"
                    data-hidden={visual_index < 0 ? "true" : undefined}
                    className={join_classes(
                        "absolute inset-y-0 left-0 pointer-events-none will-change-transform data-[hidden=true]:opacity-0",
                        styles["bottom-toolbar-indicator"]
                    )}
                >
                    <div
                        ref={(node) => {
                            get_spring().targets.indicator_pill = node
                        }}
                        className={join_classes(
                            "relative size-full rounded-full will-change-transform",
                            styles["bottom-toolbar-indicator-pill"]
                        )}
                    >
                        <div
                            ref={(node) => {
                                get_spring().targets.indicator_glow = node
                            }}
                            className={join_classes(
                                "absolute inset-0 rounded-[inherit] pointer-events-none will-change-[opacity] opacity-0",
                                "motion-reduce:transition-opacity motion-reduce:duration-120 motion-reduce:ease-[ease]",
                                styles["bottom-toolbar-indicator-glow"]
                            )}
                        />
                    </div>
                </div>

                <div
                    role="tablist"
                    aria-orientation="horizontal"
                    className="relative z-1 grid grid-flow-col auto-cols-fr items-center size-full rounded-[inherit] overflow-hidden"
                >
                    {screens.map((screen, index) => {
                        const is_committed_active = screen.id === active_screen_id
                        const is_visual_active = index === visual_index
                        const { style: custom_active_style, text_class } = get_tab_active_appearance(
                            is_visual_active,
                            active_color
                        )

                        return (
                            <button
                                key={screen.id}
                                type="button"
                                role="tab"
                                aria-selected={is_visual_active}
                                data-active={is_visual_active ? "true" : undefined}
                                className={join_classes(
                                    "group relative flex items-center justify-center size-full px-1 cursor-pointer",
                                    "[-webkit-tap-highlight-color:transparent]",
                                    "focus-visible:outline-none focus-visible:inset-ring-[1.5px] focus-visible:inset-ring-ui-border-strong",
                                    "disabled:pointer-events-none"
                                )}
                                disabled={!interactive}
                                onClick={(event) => {
                                    // Pointer interactions are owned exclusively by PointerEvents;
                                    // handle only non-pointer activations (keyboard/AT/programmatic click).
                                    if (event.detail !== 0 || gesture_ref.current !== null) return
                                    if (!screen_switcher_controller.can_switch()) return
                                    const cell_width = measure_cell_width()
                                    const spring = get_spring()
                                    spring.begin_lift(
                                        event.timeStamp,
                                        cell_width,
                                        Math.max(0, active_index) * cell_width
                                    )
                                    spring.release_lift(event.timeStamp)
                                    if (is_committed_active) return
                                    trigger_selection_haptic()
                                    set_preview_index(index)
                                    commit_screen_select(screen.id)
                                }}
                            >
                                <span
                                    ref={(node) => {
                                        get_spring().targets.item_contents[index] = node
                                    }}
                                    style={custom_active_style}
                                    className={join_classes(
                                        "flex flex-col items-center justify-center gap-0.5 max-w-full",
                                        "pointer-events-none will-change-transform",
                                        "transition-[color] duration-250 ease-[ease] motion-reduce:duration-120",
                                        "group-not-data-[active=true]:group-hover:text-ui-label",
                                        "[&_svg]:size-6.25!",
                                        text_class
                                    )}
                                >
                                    {screen.icon}
                                    {screen.label && (
                                        <span
                                            className={join_classes(
                                                "max-w-full truncate font-medium leading-none",
                                                screen.icon ? "text-[10px]" : "text-[13px]"
                                            )}
                                        >
                                            {screen.label}
                                        </span>
                                    )}
                                </span>
                            </button>
                        )
                    })}
                </div>
            </div>
        </div>
    )
}

function TopFloatingToolbar<T extends string>({
    screens,
    active_screen_id,
    visible,
    interactive,
    active_color,
    on_screen_select
}: ScreenSwitcherToolbarProps<T>) {
    return (
        <div
            ref={attach_touch_bubble_guard}
            className={join_classes(
                styles["top-toolbar-offset"],
                "fixed left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5",
                "bg-ui-surface-glass backdrop-blur-md",
                "rounded-full p-0.5",
                "border border-ui-border shadow-lg",
                "transition-[transform,opacity] duration-300 ease-in-out",
                !visible && "transform-[translate(0%,-150%)_scale(0.9)] opacity-0 pointer-events-none"
            )}
        >
            <div className="inline-flex flex-row items-center bg-transparent! backdrop-blur-none! gap-0.5">
                {screens.map((screen) => {
                    const is_active = screen.id === active_screen_id
                    const { style: custom_active_style, text_class } = get_tab_active_appearance(
                        is_active,
                        active_color
                    )

                    return (
                        <button
                            key={screen.id}
                            type="button"
                            className="focus-visible:outline-none disabled:pointer-events-none"
                            disabled={!interactive || is_active}
                            onClick={() => on_screen_select(screen.id)}
                        >
                            <HapticContainer>
                                <span
                                    className={join_classes(
                                        "relative align-middle inline-block px-3 overflow-hidden",
                                        "rounded-full",
                                        "transition duration-300 ease-in-out hover:cursor-pointer",
                                        "w-[clamp(80px,22vw,120px)] h-8"
                                    )}
                                >
                                    <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap">
                                        <span
                                            style={custom_active_style}
                                            className={join_classes(
                                                "flex flex-row items-center justify-center gap-1 transition-colors",
                                                screen.label ? "[&_svg]:size-3.5!" : "[&_svg]:size-4!",
                                                text_class
                                            )}
                                        >
                                            {screen.icon}
                                            {screen.label && (
                                                <span className="text-xs font-semibold leading-none">
                                                    {screen.label}
                                                </span>
                                            )}
                                        </span>
                                    </span>
                                </span>
                            </HapticContainer>
                        </button>
                    )
                })}
            </div>
        </div>
    )
}

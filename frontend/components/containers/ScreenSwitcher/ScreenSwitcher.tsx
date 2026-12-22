"use client"

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState
} from "react"
import { flushSync } from "react-dom"
import type { ReactNode } from "react"
import { useController, useMergedRef } from "../../hooks"
import { join_classes } from "../../utils"
import { resolve_host_status, screen_switcher_controller } from "./ScreenSwitcherController"
import { ScreenSwitcherToolbarHost } from "./ScreenSwitcherToolbar"
import { SwipeTransitionEngine, resolve_remember_scroll } from "./swipe_transition_engine"
import type { ScreenSwitcherProps, SwitchScreenEventDetail } from "./types"

interface HostContextValue {
    switcher_id: string | null
    screen_id: string | null
    is_toolbar_hidden: boolean
}

const ScreenSwitcherHostContext = createContext<HostContextValue>({
    switcher_id: null,
    screen_id: null,
    is_toolbar_hidden: false
})

const overscroll_disabled_switchers = new Set<string>()

function sync_root_overscroll(): void {
    if (typeof document === "undefined") return
    document.documentElement.style.overscrollBehaviorY = overscroll_disabled_switchers.size > 0 ? "none" : ""
}

function RootOverscrollLock({
    switcher_id,
    host_switcher_id,
    host_screen_id,
    overscroll_enabled
}: {
    switcher_id: string
    host_switcher_id: string | null
    host_screen_id: string | null
    overscroll_enabled: boolean
}) {
    const is_host_visible = useController(screen_switcher_controller, {
        events: "change",
        selector: (state) => resolve_host_status(state, host_switcher_id, host_screen_id).is_host_visible,
        server_snapshot: true
    })
    const disabled = is_host_visible && !overscroll_enabled

    useEffect(() => {
        if (!disabled) return
        overscroll_disabled_switchers.add(switcher_id)
        sync_root_overscroll()
        return () => {
            overscroll_disabled_switchers.delete(switcher_id)
            sync_root_overscroll()
        }
    }, [switcher_id, disabled])

    return null
}

/**
 * Window-scroll ScreenSwitcher with strict 6-step DOM swipe transitions.
 *
 * All swipe lifecycle mutations (fixed positioning, spacer sizing, containing block
 * compensation, GPU transform tracking, and static + scroll restoration) execute inside
 * SwipeTransitionEngine without re-rendering panel subtrees during gestures.
 */
export function ScreenSwitcher<T extends string = string>({
    id,
    screens,
    active_screen_id,
    default_active_screen_id,
    on_screen_change_start,
    on_screen_change,
    keep_alive_default = false,
    remember_scroll = true,
    className,
    toolbar_layout = "bottom-floating",
    toolbar_hidden = false,
    active_color,
    ref,
    ...props
}: ScreenSwitcherProps<T>) {
    const fallback_id = useId()
    const switcher_instance_id = id ?? fallback_id
    const {
        switcher_id: host_switcher_id,
        screen_id: host_screen_id,
        is_toolbar_hidden: is_host_toolbar_hidden
    } = useContext(ScreenSwitcherHostContext)

    const [internal_active_screen_id, set_internal_active_screen_id] = useState<T>(
        default_active_screen_id ?? screens[0]?.id
    )
    const [mounted_preview_ids, set_mounted_preview_ids] = useState<T[]>([])
    const current_active_screen_id = active_screen_id !== undefined ? active_screen_id : internal_active_screen_id

    const container_element_ref = useRef<HTMLDivElement | null>(null)
    const spacer_element_ref = useRef<HTMLDivElement | null>(null)
    const panel_elements_ref = useRef<Map<T, HTMLDivElement>>(new Map())
    const last_committed_screen_id_ref = useRef<T>(current_active_screen_id)
    const skip_next_layout_scroll_ref = useRef(false)
    const set_container_element_ref = useMergedRef(container_element_ref, ref)

    const active_screen = screens.find((screen) => screen.id === current_active_screen_id)
    const active_overscroll_enabled = active_screen?.overscroll_enabled ?? true
    const is_toolbar_suppressed = is_host_toolbar_hidden || toolbar_hidden

    const latest_props_ref = useRef({
        screens,
        current_active_screen_id,
        active_screen_id,
        keep_alive_default,
        remember_scroll,
        on_screen_change_start,
        on_screen_change
    })

    useLayoutEffect(() => {
        latest_props_ref.current = {
            screens,
            current_active_screen_id,
            active_screen_id,
            keep_alive_default,
            remember_scroll,
            on_screen_change_start,
            on_screen_change
        }
    })

    const engine_ref = useRef<SwipeTransitionEngine<T> | null>(null)

    const get_engine = useCallback((): SwipeTransitionEngine<T> => {
        if (!engine_ref.current) {
            engine_ref.current = new SwipeTransitionEngine<T>(switcher_instance_id, {
                get_snapshot: () => {
                    const latest = latest_props_ref.current
                    return {
                        screens: latest.screens,
                        active_screen_id: latest.current_active_screen_id,
                        keep_alive_default: latest.keep_alive_default,
                        remember_scroll_default: latest.remember_scroll,
                        container_el: container_element_ref.current,
                        spacer_el: spacer_element_ref.current,
                        get_panel_el: (screen_id: T) => panel_elements_ref.current.get(screen_id) ?? null
                    }
                },
                ensure_screens_mounted: (screen_ids: T[]) => {
                    flushSync(() => {
                        set_mounted_preview_ids(screen_ids)
                    })
                },
                on_screen_change_start: (screen_id: T) => {
                    latest_props_ref.current.on_screen_change_start?.(screen_id)
                },
                on_transition_settled: (switched_screen_id: T | null) => {
                    set_mounted_preview_ids((prev) => (prev.length === 0 ? prev : []))
                    if (switched_screen_id !== null) {
                        // Step 6 already restored window.scrollY synchronously before React commits
                        skip_next_layout_scroll_ref.current = true
                        const latest = latest_props_ref.current
                        if (latest.active_screen_id === undefined) {
                            latest.current_active_screen_id = switched_screen_id
                            set_internal_active_screen_id(switched_screen_id)
                        }
                        latest.on_screen_change?.(switched_screen_id)
                    }
                }
            })
        }
        return engine_ref.current
    }, [switcher_instance_id])

    // Bind gesture engine to container element and cleanly tear down on unmount
    useEffect(() => {
        const container_el = container_element_ref.current
        if (!container_el) return
        const engine = get_engine()
        engine.bind(container_el)
        return () => {
            engine.destroy()
            if (engine_ref.current === engine) {
                engine_ref.current = null
            }
        }
    }, [get_engine])

    // Register instance with global controller
    useLayoutEffect(() => {
        return screen_switcher_controller.register({
            id: switcher_instance_id,
            parent_id: host_switcher_id,
            parent_screen_id: host_screen_id,
            active_screen_id: latest_props_ref.current.current_active_screen_id,
            preview_screen_id: null,
            is_transitioning: false,
            last_change_animated: false
        })
    }, [switcher_instance_id, host_switcher_id, host_screen_id])

    // Sync active_screen_id changes into controller
    useLayoutEffect(() => {
        screen_switcher_controller.update_instance(switcher_instance_id, {
            parent_id: host_switcher_id,
            parent_screen_id: host_screen_id,
            active_screen_id: current_active_screen_id
        })
    }, [switcher_instance_id, host_switcher_id, host_screen_id, current_active_screen_id])

    // Restore target scroll once for non-swipe screen changes (toolbar click, controller API, or controlled prop update).
    // Swipe transitions restore scroll synchronously in Step 6 and set skip_next_layout_scroll_ref.
    // Never triggers when a parent switcher toggles host visibility without changing this switcher's active_screen_id.
    useLayoutEffect(() => {
        if (last_committed_screen_id_ref.current === current_active_screen_id) return
        last_committed_screen_id_ref.current = current_active_screen_id

        if (skip_next_layout_scroll_ref.current) {
            skip_next_layout_scroll_ref.current = false
            return
        }

        if (!screen_switcher_controller.is_instance_host_visible(switcher_instance_id)) return

        const latest = latest_props_ref.current
        const target_screen = latest.screens.find((screen) => screen.id === current_active_screen_id)
        if (!target_screen) return

        const target_remember = resolve_remember_scroll(
            target_screen,
            latest.keep_alive_default,
            latest.remember_scroll
        )
        const engine = get_engine()
        const target_scroll_y = engine.get_restore_scroll_y(target_screen.id, target_remember)
        window.scrollTo(0, target_scroll_y)
        engine.begin_scroll_sync_barrier()
    }, [current_active_screen_id, switcher_instance_id, get_engine])

    const switch_screen_instant = useCallback(
        (target_screen_id: T, block_on_overscroll: boolean): boolean => {
            const engine = get_engine()
            if (engine.is_busy() || !screen_switcher_controller.can_switch(block_on_overscroll)) return false

            const latest = latest_props_ref.current
            if (target_screen_id === latest.current_active_screen_id) return false

            const target_screen = latest.screens.find((screen) => screen.id === target_screen_id)
            if (!target_screen) return false

            const is_host_visible = screen_switcher_controller.is_instance_host_visible(switcher_instance_id)
            if (is_host_visible) {
                const current_screen = latest.screens.find((screen) => screen.id === latest.current_active_screen_id)
                if (current_screen) {
                    const current_remember = resolve_remember_scroll(
                        current_screen,
                        latest.keep_alive_default,
                        latest.remember_scroll
                    )
                    engine.record_scroll(current_screen.id, current_remember)
                }
            }

            latest.on_screen_change_start?.(target_screen.id)
            if (latest.active_screen_id === undefined) {
                set_internal_active_screen_id(target_screen.id)
            }
            latest.on_screen_change?.(target_screen.id)
            return true
        },
        [get_engine, switcher_instance_id]
    )

    const handle_toolbar_select = useCallback(
        (screen_id: T): boolean => switch_screen_instant(screen_id, true),
        [switch_screen_instant]
    )

    // React to imperative switch_screen events from controller
    useEffect(() => {
        const handle_switch = (event: Event) => {
            const custom_event = event as CustomEvent<SwitchScreenEventDetail>
            if (!custom_event.detail || custom_event.detail.switcher_id !== switcher_instance_id) return
            switch_screen_instant(custom_event.detail.screen_id as T, false)
        }
        screen_switcher_controller.addEventListener("switch_screen", handle_switch)
        return () => {
            screen_switcher_controller.removeEventListener("switch_screen", handle_switch)
        }
    }, [switcher_instance_id, switch_screen_instant])

    const set_panel_element = useCallback((screen_id: T, element: HTMLDivElement | null) => {
        if (element) {
            panel_elements_ref.current.set(screen_id, element)
        } else {
            panel_elements_ref.current.delete(screen_id)
        }
    }, [])

    return (
        <div
            ref={set_container_element_ref}
            className={join_classes("w-full min-h-[calc(100vh-var(--ui-safe-top))]", className)}
            {...props}
        >
            {screens.map((screen) => {
                const is_active = screen.id === current_active_screen_id
                const is_keep_alive = screen.keep_alive ?? keep_alive_default
                const is_preview_mounted = mounted_preview_ids.includes(screen.id)
                if (!is_active && !is_keep_alive && !is_preview_mounted) return null

                return (
                    <ScreenSwitcherPanel
                        key={screen.id}
                        switcher_id={switcher_instance_id}
                        screen_id={screen.id}
                        is_active={is_active}
                        is_toolbar_hidden={is_toolbar_suppressed}
                        on_element_ref={set_panel_element}
                    >
                        {screen.content}
                    </ScreenSwitcherPanel>
                )
            })}

            {/* Spacer held by SwipeTransitionEngine during Step 3-5 to prevent document height collapse */}
            <div ref={spacer_element_ref} className="hidden w-full" aria-hidden="true" />

            <RootOverscrollLock
                switcher_id={switcher_instance_id}
                host_switcher_id={host_switcher_id}
                host_screen_id={host_screen_id}
                overscroll_enabled={active_overscroll_enabled}
            />

            <ScreenSwitcherToolbarHost
                switcher_id={switcher_instance_id}
                host_switcher_id={host_switcher_id}
                host_screen_id={host_screen_id}
                screens={screens}
                active_screen_id={current_active_screen_id}
                toolbar_layout={toolbar_layout}
                toolbar_suppressed={is_toolbar_suppressed}
                active_color={active_color}
                on_screen_select={handle_toolbar_select}
            />
        </div>
    )
}

function ScreenSwitcherPanel<T extends string>({
    switcher_id,
    screen_id,
    is_active,
    is_toolbar_hidden,
    on_element_ref,
    children
}: {
    switcher_id: string
    screen_id: T
    is_active: boolean
    is_toolbar_hidden: boolean
    on_element_ref: (screen_id: T, el: HTMLDivElement | null) => void
    children: ReactNode
}) {
    const attach_panel_ref = useCallback(
        (el: HTMLDivElement | null) => {
            on_element_ref(screen_id, el)
        },
        [on_element_ref, screen_id]
    )

    const host_context = useMemo<HostContextValue>(
        () => ({
            switcher_id,
            screen_id,
            is_toolbar_hidden
        }),
        [switcher_id, screen_id, is_toolbar_hidden]
    )

    return (
        <ScreenSwitcherHostContext value={host_context}>
            <div
                ref={attach_panel_ref}
                data-active={is_active ? "true" : "false"}
                className="block w-full data-[active=false]:not-data-[transition-visible=true]:hidden"
            >
                {children}
            </div>
        </ScreenSwitcherHostContext>
    )
}

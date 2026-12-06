"use client"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ios_uikit } from "@/infra"
import { create_press_gesture } from "@/infra/gestures"
import { Menu } from "../controls/Menu"
import { useEscapeKey } from "../hooks"
import { Portal } from "./Portal"
import { Transition } from "./Transition"

import type { MouseEvent as ReactMouseEvent, PointerEvent, ReactNode, Ref } from "react"
import type { UIKitMenuItem, UIKitMenuSection } from "@/infra"
import type { MenuItem, MenuSection } from "../controls/Menu"

export type ContextMenuProps = {
    children: ReactNode
    sections: MenuSection[]
    on_select?: (key: string, item: MenuItem) => void
    header?: ReactNode
    footer?: ReactNode
    selected_key?: string
    default_selected_key?: string
    enable_haptic?: boolean
    disabled?: boolean
    /** Whether to use native iOS popover menu when available (defaults to true) */
    native?: boolean
    long_press_ms?: number
    close_after_select?: boolean
    close_label?: string
    unmount_on_exit?: boolean
    on_click_trigger?: (event: PointerEvent<HTMLDivElement>) => void
    // className and ref apply to the trigger wrapper, not to the menu panel.
    className?: string
    ref?: Ref<HTMLDivElement>
}

function resolve_native_text(override: string | undefined, node: ReactNode): string | null {
    if (override !== undefined) return override
    if (node == null || typeof node === "boolean") return ""
    if (typeof node === "string") return node
    if (typeof node === "number") return String(node)
    return null
}

function build_native_sections(sections: MenuSection[]): UIKitMenuSection[] | null {
    const result: UIKitMenuSection[] = []
    for (const section of sections) {
        const title =
            section.title != null || section.native_title !== undefined
                ? resolve_native_text(section.native_title, section.title)
                : undefined
        if (title === null) return null
        const items: UIKitMenuItem[] = []
        for (const item of section.items) {
            const label = resolve_native_text(item.native_label, item.label)
            const description =
                item.description != null || item.native_description !== undefined
                    ? resolve_native_text(item.native_description, item.description)
                    : undefined
            if (label === null || description === null) return null
            items.push({
                key: item.key,
                label,
                description: description || undefined,
                icon: item.native_icon,
                disabled: item.disabled,
                tone: item.tone
            })
        }
        if (items.length > 0) {
            result.push({ title: title || undefined, items })
        }
    }
    return result
}

function get_context_menu_render_point(
    context_menu_element: HTMLElement,
    context_menu_point: [number, number]
): [number, number] {
    const safe_padding = 12
    const max_x = Math.max(safe_padding, window.innerWidth - context_menu_element.offsetWidth - safe_padding)
    const max_y = Math.max(safe_padding, window.innerHeight - context_menu_element.offsetHeight - safe_padding)
    const next_x = Math.min(Math.max(context_menu_point[0], safe_padding), max_x)
    const next_y = Math.min(Math.max(context_menu_point[1], safe_padding), max_y)

    return [next_x, next_y]
}

function ContextMenu({
    children,
    disabled = false,
    native = true,
    long_press_ms = 300,
    close_after_select = true,
    close_label = "Close",
    unmount_on_exit = true,
    on_click_trigger,
    className,
    ref,
    sections,
    on_select,
    enable_haptic = true,
    header,
    footer,
    selected_key,
    default_selected_key
}: ContextMenuProps) {
    const backdrop_press_active_ref = useRef(false)
    const context_menu_active_ref = useRef(false)
    const menu_element_ref = useRef<HTMLDivElement | null>(null)

    const [show_context_menu, set_show_context_menu] = useState(false)
    const [context_menu_point, set_context_menu_point] = useState<[number, number]>([0, 0])
    const [context_menu_render_point, set_context_menu_render_point] = useState<[number, number]>([0, 0])
    const [inner_selected_key, set_inner_selected_key] = useState(default_selected_key)

    const current_selected_key = selected_key ?? inner_selected_key
    const has_context_menu = Boolean(sections && sections.length > 0)

    const context_menu_enter_from = useMemo(() => ({ transform: "scale(0.0)" }), [])
    const context_menu_enter_to = useMemo(() => ({ transform: "scale(1.0)" }), [])

    const close_context_menu = useCallback(() => {
        backdrop_press_active_ref.current = false
        set_show_context_menu(false)
    }, [])

    useEscapeKey(show_context_menu, close_context_menu)

    const open_context_menu = useCallback(
        (client_x: number, client_y: number, target_el?: HTMLElement | null) => {
            if (disabled || !has_context_menu) return

            let final_x = client_x
            let final_y = client_y

            if (final_x === 0 && final_y === 0 && target_el) {
                const rect = target_el.getBoundingClientRect()
                final_x = Math.round(rect.left + rect.width / 2)
                final_y = Math.round(rect.top + rect.height / 2)
            }

            if (native && close_after_select !== false && ios_uikit.modals.supports("menu")) {
                const native_sections = build_native_sections(sections)
                if (native_sections && native_sections.length > 0) {
                    ios_uikit.modals
                        .open("menu", {
                            anchor_rect: { x: final_x, y: final_y, width: 1, height: 1 },
                            props: {
                                selected_key: current_selected_key,
                                sections: native_sections,
                                haptic: enable_haptic ? "selection" : false
                            }
                        })
                        .result.then((result) => {
                            if (result?.cancelled || !result?.key) return
                            for (const section of sections) {
                                const matched = section.items.find((item) => item.key === result.key)
                                if (matched && !matched.disabled) {
                                    if (selected_key === undefined) {
                                        set_inner_selected_key(matched.key)
                                    }
                                    on_select?.(matched.key, matched)
                                    matched.on_click?.()
                                    break
                                }
                            }
                        })
                        .catch(() => {})
                    return
                }
            }

            set_context_menu_point([final_x, final_y])
            set_context_menu_render_point([final_x, final_y])
            set_show_context_menu(true)
        },
        [
            close_after_select,
            current_selected_key,
            disabled,
            enable_haptic,
            has_context_menu,
            native,
            on_select,
            sections,
            selected_key
        ]
    )

    useLayoutEffect(() => {
        if (!show_context_menu || !menu_element_ref.current) return

        const next_render_point = get_context_menu_render_point(menu_element_ref.current, context_menu_point)
        set_context_menu_render_point((prev) => {
            if (prev[0] === next_render_point[0] && prev[1] === next_render_point[1]) {
                return prev
            }
            return next_render_point
        })
    }, [show_context_menu, context_menu_point, sections])

    const press_config_ref = useRef({
        disabled,
        has_context_menu,
        on_click_trigger,
        open_context_menu
    })
    const press_gesture_ref = useRef<ReturnType<typeof create_press_gesture<PointerEvent<HTMLDivElement>>> | null>(null)

    useLayoutEffect(() => {
        press_config_ref.current = {
            disabled,
            has_context_menu,
            on_click_trigger,
            open_context_menu
        }
    })

    useLayoutEffect(() => {
        const gesture = create_press_gesture<PointerEvent<HTMLDivElement>>({
            enabled: (event) => {
                const cfg = press_config_ref.current
                if (event.button !== 0) return false
                if (cfg.on_click_trigger) return true
                return !cfg.disabled && cfg.has_context_menu
            },
            click: {
                on_trigger: (event) => {
                    press_config_ref.current.on_click_trigger?.(event)
                }
            },
            long_press: {
                enabled: (event) => {
                    const cfg = press_config_ref.current
                    return cfg.has_context_menu && !cfg.disabled && event.pointerType === "touch"
                },
                on_trigger: (event) => {
                    press_config_ref.current.open_context_menu(event.clientX, event.clientY, event.currentTarget)
                },
                ms: long_press_ms
            }
        })
        press_gesture_ref.current = gesture

        return () => {
            gesture.reset_press()
            if (press_gesture_ref.current === gesture) {
                press_gesture_ref.current = null
            }
        }
    }, [long_press_ms])

    useEffect(() => {
        if (disabled || (!has_context_menu && !on_click_trigger)) {
            press_gesture_ref.current?.reset_press()
        }
    }, [disabled, has_context_menu, on_click_trigger])

    const handle_context_menu = (event: ReactMouseEvent<HTMLDivElement>) => {
        if (disabled || !has_context_menu) return

        event.preventDefault()
        event.stopPropagation()
        open_context_menu(event.clientX, event.clientY, event.currentTarget)
    }

    return (
        <>
            <div
                ref={ref}
                className={className}
                onContextMenu={handle_context_menu}
                onPointerDown={(event) => press_gesture_ref.current?.on_pointer_down(event)}
                onPointerMove={(event) => press_gesture_ref.current?.on_pointer_move(event)}
                onPointerUp={(event) => press_gesture_ref.current?.on_pointer_up(event)}
                onPointerCancel={(event) => press_gesture_ref.current?.on_pointer_cancel(event)}
                onPointerLeave={(event) => press_gesture_ref.current?.on_pointer_leave(event)}
            >
                {children}
            </div>
            {has_context_menu && !disabled && (
                <Portal>
                    <Transition
                        duration={300}
                        enter_from={context_menu_enter_from}
                        enter_to={context_menu_enter_to}
                        show={show_context_menu}
                        mount_on_init={false}
                        unmount_on_exit={unmount_on_exit}
                        className="fixed inset-0 z-100"
                        style={{
                            transformOrigin: `${context_menu_point[0]}px ${context_menu_point[1]}px`
                        }}
                    >
                        <button
                            type="button"
                            aria-label={close_label}
                            className="fixed inset-0 block w-full h-full"
                            onPointerDown={(event) => {
                                event.stopPropagation()
                                backdrop_press_active_ref.current = true
                                close_context_menu()
                            }}
                            onClick={(event) => {
                                event.stopPropagation()
                                if (!backdrop_press_active_ref.current) return
                                close_context_menu()
                            }}
                        />
                        <div
                            ref={menu_element_ref}
                            className="fixed z-10 w-[min(208px,calc(100vw-24px))]"
                            style={{
                                left: context_menu_render_point[0],
                                top: context_menu_render_point[1]
                            }}
                            onContextMenu={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                            }}
                            onPointerDown={(event) => {
                                event.stopPropagation()
                                context_menu_active_ref.current = true
                            }}
                            onClickCapture={(event) => {
                                if (!context_menu_active_ref.current) {
                                    event.stopPropagation()
                                }
                                context_menu_active_ref.current = false
                            }}
                            onClick={(event) => {
                                event.stopPropagation()
                            }}
                        >
                            <Menu
                                className="overscroll-none overflow-auto w-full"
                                header={header}
                                footer={footer}
                                selected_key={current_selected_key}
                                default_selected_key={default_selected_key}
                                sections={sections || []}
                                enable_haptic={enable_haptic}
                                on_select={(key, item) => {
                                    if (selected_key === undefined) {
                                        set_inner_selected_key(key)
                                    }
                                    on_select?.(key, item)
                                    if (close_after_select === false) return
                                    close_context_menu()
                                }}
                            />
                        </div>
                    </Transition>
                </Portal>
            )}
        </>
    )
}

export { ContextMenu }

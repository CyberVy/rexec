"use client"

import { ArrowDown } from "lucide-react"
import { memo, useCallback, useRef, useState } from "react"
import type { CSSProperties } from "react"
import { Button, button_effects, EmptyState, Transition } from "@/components"
import type { TransitionStyle } from "@/components"
import { useController } from "@/components/hooks"
import { is_element_hidden } from "@/components/utils"
import { pty_controller } from "@/core/controllers/pty_controller"
import type { TerminalBufferSnapshot, TerminalStyledLine, TerminalStyledRun } from "@/core/terminal_buffer"

const TERMINAL_FONT_SIZE = 13
const TERMINAL_LINE_HEIGHT = 1.45
const MIN_COLS = 20
const MAX_COLS = 300
const MIN_ROWS = 10
const MAX_ROWS = 120
const LIVE_SYNC_THROTTLE_MS = 75
const SYNC_OUTPUT_DEFER_MS = 35
const MAX_SYNC_OUTPUT_DEFERS = 2
const RESIZE_DEBOUNCE_MS = 90
const WHEEL_THROTTLE_MS = 45
const NEAR_BOTTOM_THRESHOLD_PX = 48

const EMPTY_SNAPSHOT: TerminalBufferSnapshot = {
    buffer_type: "normal",
    cols: 80,
    rows: 24,
    lines: []
}

interface ScrollFollowState {
    mode: "following" | "detached"
    has_unread: boolean
}

const FOLLOWING_STATE: ScrollFollowState = {
    mode: "following",
    has_unread: false
}

const JUMP_BUTTON_ENTER_FROM: TransitionStyle = { opacity: 0, transform: "translateY(4px) scale(0.92)" }
const JUMP_BUTTON_ENTER_TO: TransitionStyle = { opacity: 1, transform: "translateY(0) scale(1)" }

export interface TerminalSurfaceProps {
    padding_className?: string
    empty_title?: string
}

function is_viewport_at_bottom(viewport: HTMLElement): boolean {
    const has_overflow = viewport.scrollHeight > viewport.clientHeight + NEAR_BOTTOM_THRESHOLD_PX
    if (!has_overflow) return true
    const distance_from_bottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
    return distance_from_bottom < NEAR_BOTTOM_THRESHOLD_PX
}

function has_active_selection_inside(container: HTMLElement | null): boolean {
    if (!container || typeof window === "undefined") return false
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
    const anchor = selection.anchorNode
    const focus = selection.focusNode
    return Boolean((anchor && container.contains(anchor)) || (focus && container.contains(focus)))
}

function build_run_style(run: TerminalStyledRun): CSSProperties | undefined {
    const style: CSSProperties = {}
    let has_style = false

    if (run.fg) {
        style.color = run.fg
        has_style = true
    }
    if (run.bg) {
        style.backgroundColor = run.bg
        has_style = true
    }
    if (run.bold) {
        style.fontWeight = 600
        has_style = true
    }
    if (run.italic) {
        style.fontStyle = "italic"
        has_style = true
    }
    if (run.dim) {
        style.color = `color-mix(in srgb, ${run.fg ?? "currentColor"} 65%, transparent)`
        has_style = true
    }
    if (run.underline && run.strikethrough) {
        style.textDecoration = "underline line-through"
        has_style = true
    } else if (run.underline) {
        style.textDecoration = "underline"
        has_style = true
    } else if (run.strikethrough) {
        style.textDecoration = "line-through"
        has_style = true
    }

    return has_style ? style : undefined
}

interface TerminalLineProps {
    line: TerminalStyledLine
    is_focused: boolean
    cursor_ref: React.RefObject<HTMLSpanElement | null>
}

// Memoized so unchanged scrollback lines (same object across snapshots) skip rendering.
const TerminalLine = memo(function TerminalLine({ line, is_focused, cursor_ref }: TerminalLineProps) {
    return (
        <div className="min-h-[1.45em]">
            {line.runs.length === 0 ? (
                <br />
            ) : (
                line.runs.map((run, run_index) => {
                    if (run.is_cursor) {
                        return (
                            <span
                                key={run_index}
                                ref={cursor_ref}
                                className={
                                    is_focused
                                        ? "bg-foreground text-background rounded-[1px]"
                                        : "bg-foreground/20 ring-1 ring-inset ring-foreground/60 rounded-[1px]"
                                }
                            >
                                {run.text}
                            </span>
                        )
                    }
                    const style = build_run_style(run)
                    return style ? (
                        <span key={run_index} style={style}>
                            {run.text}
                        </span>
                    ) : (
                        <span key={run_index}>{run.text}</span>
                    )
                })
            )}
        </div>
    )
})

export function TerminalSurface({ padding_className = "px-3 py-2.5", empty_title }: TerminalSurfaceProps = {}) {
    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const is_connected = pty_state.status === "connected"

    const [snapshot, set_snapshot] = useState<TerminalBufferSnapshot>(EMPTY_SNAPSHOT)
    const [is_focused, set_is_focused] = useState(false)
    const [scroll_follow, set_scroll_follow] = useState<ScrollFollowState>(FOLLOWING_STATE)

    const wrapper_ref = useRef<HTMLDivElement | null>(null)
    const viewport_ref = useRef<HTMLDivElement | null>(null)
    const ruler_ref = useRef<HTMLSpanElement | null>(null)
    const ime_input_ref = useRef<HTMLTextAreaElement | null>(null)
    const cursor_span_ref = useRef<HTMLSpanElement | null>(null)
    const is_composing_ref = useRef(false)
    const is_dark_ref = useRef(
        typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : true
    )
    const scroll_follow_ref = useRef<ScrollFollowState>(FOLLOWING_STATE)
    const last_wheel_ms_ref = useRef(0)

    const commit_scroll_follow = useCallback((next: ScrollFollowState) => {
        const prev = scroll_follow_ref.current
        if (prev.mode === next.mode && prev.has_unread === next.has_unread) return
        scroll_follow_ref.current = next
        set_scroll_follow(next)
    }, [])

    const scroll_to_bottom = useCallback(() => {
        const viewport = viewport_ref.current
        if (!viewport) return
        viewport.scrollTo({
            top: viewport.scrollHeight,
            behavior: "smooth"
        })
    }, [])

    const handle_scroll = useCallback(() => {
        const viewport = viewport_ref.current
        if (!viewport || is_element_hidden(viewport)) return
        if (is_viewport_at_bottom(viewport)) {
            commit_scroll_follow(FOLLOWING_STATE)
        } else {
            commit_scroll_follow({
                mode: "detached",
                has_unread: scroll_follow_ref.current.has_unread
            })
        }
    }, [commit_scroll_follow])

    const attach_viewport = useCallback(
        (viewport: HTMLDivElement | null) => {
            viewport_ref.current = viewport
            if (!viewport) return

            const dark_media = window.matchMedia("(prefers-color-scheme: dark)")
            is_dark_ref.current = dark_media.matches

            let sync_timer: ReturnType<typeof setTimeout> | null = null
            let resize_timer: ReturnType<typeof setTimeout> | null = null
            let scroll_raf: number | null = null
            let sync_defers = 0
            let has_pending_update = false
            let has_pending_output = false
            let last_snapshot_ms = 0
            let sync_raf: number | null = null

            const run_snapshot = (force = false) => {
                if (!force && has_active_selection_inside(viewport)) {
                    has_pending_update = true
                    return
                }

                if (!force && pty_controller.is_synchronized_output_active() && sync_defers < MAX_SYNC_OUTPUT_DEFERS) {
                    sync_defers += 1
                    sync_timer = setTimeout(() => {
                        sync_timer = null
                        run_snapshot(false)
                    }, SYNC_OUTPUT_DEFER_MS)
                    return
                }

                sync_defers = 0
                has_pending_update = false
                const is_new_output = has_pending_output
                has_pending_output = false

                last_snapshot_ms = performance.now()
                const next = pty_controller.get_snapshot(is_dark_ref.current)
                set_snapshot(next)

                if (next.buffer_type !== "normal") {
                    commit_scroll_follow(FOLLOWING_STATE)
                    return
                }

                if (scroll_follow_ref.current.mode === "detached" && is_new_output) {
                    commit_scroll_follow({
                        mode: "detached",
                        has_unread: true
                    })
                }

                if (scroll_raf !== null) cancelAnimationFrame(scroll_raf)
                scroll_raf = requestAnimationFrame(() => {
                    scroll_raf = null
                    const current_viewport = viewport_ref.current
                    if (!current_viewport) return
                    if (scroll_follow_ref.current.mode === "following") {
                        current_viewport.scrollTop = current_viewport.scrollHeight
                    } else if (is_viewport_at_bottom(current_viewport)) {
                        commit_scroll_follow(FOLLOWING_STATE)
                    }
                })
            }

            // Leading edge: output after an idle gap renders on the next frame; bursts coalesce into one snapshot per window.
            const schedule_snapshot = () => {
                if (sync_timer !== null || sync_raf !== null) return
                const wait_ms = LIVE_SYNC_THROTTLE_MS - (performance.now() - last_snapshot_ms)
                if (wait_ms <= 0) {
                    sync_raf = requestAnimationFrame(() => {
                        sync_raf = null
                        run_snapshot(false)
                    })
                    return
                }
                sync_timer = setTimeout(() => {
                    sync_timer = null
                    run_snapshot(false)
                }, wait_ms)
            }

            const measure_and_resize = () => {
                const current_viewport = viewport_ref.current
                if (!current_viewport) return

                const computed = getComputedStyle(current_viewport)
                const pad_x =
                    (Number.parseFloat(computed.paddingLeft) || 0) + (Number.parseFloat(computed.paddingRight) || 0)
                const pad_y =
                    (Number.parseFloat(computed.paddingTop) || 0) + (Number.parseFloat(computed.paddingBottom) || 0)
                const inner_width = Math.max(0, current_viewport.clientWidth - pad_x)
                const inner_height = Math.max(0, current_viewport.clientHeight - pad_y)
                if (inner_width <= 0 || inner_height <= 0) return

                const ruler_rect = ruler_ref.current?.getBoundingClientRect()
                const char_width = ruler_rect && ruler_rect.width > 0 ? ruler_rect.width / 10 : TERMINAL_FONT_SIZE * 0.6
                const row_height =
                    ruler_rect && ruler_rect.height > 0 ? ruler_rect.height : TERMINAL_FONT_SIZE * TERMINAL_LINE_HEIGHT

                const measured_cols = Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor(inner_width / char_width)))
                const measured_rows = Math.max(MIN_ROWS, Math.min(MAX_ROWS, Math.floor(inner_height / row_height)))

                pty_controller.resize(measured_cols, measured_rows)
            }

            const schedule_resize = () => {
                if (resize_timer !== null) clearTimeout(resize_timer)
                resize_timer = setTimeout(() => {
                    resize_timer = null
                    measure_and_resize()
                }, RESIZE_DEBOUNCE_MS)
            }

            const on_color_scheme_change = (event: MediaQueryListEvent) => {
                is_dark_ref.current = event.matches
                run_snapshot(true)
            }
            dark_media.addEventListener("change", on_color_scheme_change)

            const on_selection_change = () => {
                if (!has_active_selection_inside(viewport) && has_pending_update) {
                    run_snapshot(false)
                }
            }
            document.addEventListener("selectionchange", on_selection_change)

            const on_output = () => {
                has_pending_output = true
                schedule_snapshot()
            }
            const on_buffer_switch = () => {
                commit_scroll_follow(FOLLOWING_STATE)
                schedule_snapshot()
            }
            const on_reset = () => {
                if (sync_timer !== null) {
                    clearTimeout(sync_timer)
                    sync_timer = null
                }
                if (sync_raf !== null) {
                    cancelAnimationFrame(sync_raf)
                    sync_raf = null
                }
                has_pending_update = false
                has_pending_output = false
                commit_scroll_follow(FOLLOWING_STATE)
                run_snapshot(true)
            }
            pty_controller.addEventListener("output", on_output)
            pty_controller.addEventListener("buffer_switch", on_buffer_switch)
            pty_controller.addEventListener("reset", on_reset)

            const resize_observer = new ResizeObserver(() => {
                if (is_element_hidden(viewport)) return
                if (scroll_follow_ref.current.mode === "following") {
                    viewport.scrollTop = viewport.scrollHeight
                } else if (is_viewport_at_bottom(viewport)) {
                    commit_scroll_follow(FOLLOWING_STATE)
                }
                schedule_resize()
            })
            resize_observer.observe(viewport)

            // Initial capture and measurement
            run_snapshot(true)
            requestAnimationFrame(() => {
                measure_and_resize()
            })

            return () => {
                if (sync_timer !== null) clearTimeout(sync_timer)
                if (resize_timer !== null) clearTimeout(resize_timer)
                if (scroll_raf !== null) cancelAnimationFrame(scroll_raf)
                if (sync_raf !== null) cancelAnimationFrame(sync_raf)
                dark_media.removeEventListener("change", on_color_scheme_change)
                document.removeEventListener("selectionchange", on_selection_change)
                pty_controller.removeEventListener("output", on_output)
                pty_controller.removeEventListener("buffer_switch", on_buffer_switch)
                pty_controller.removeEventListener("reset", on_reset)
                resize_observer.disconnect()
                if (viewport_ref.current === viewport) {
                    viewport_ref.current = null
                }
            }
        },
        [commit_scroll_follow]
    )

    const sync_ime_anchor = useCallback(() => {
        const wrapper = wrapper_ref.current
        const ime_input = ime_input_ref.current
        if (!wrapper || !ime_input) return

        const cursor_span = cursor_span_ref.current
        if (!cursor_span) {
            ime_input.style.left = "12px"
            ime_input.style.top = `${Math.max(12, wrapper.clientHeight - 28)}px`
            return
        }

        const wrapper_rect = wrapper.getBoundingClientRect()
        const cursor_rect = cursor_span.getBoundingClientRect()
        const left = Math.max(8, Math.min(wrapper_rect.width - 16, cursor_rect.left - wrapper_rect.left))
        const top = Math.max(8, Math.min(wrapper_rect.height - 24, cursor_rect.top - wrapper_rect.top))
        ime_input.style.left = `${left}px`
        ime_input.style.top = `${top}px`
    }, [])

    const handle_viewport_click = () => {
        if (!is_connected) return
        if (has_active_selection_inside(viewport_ref.current)) return
        sync_ime_anchor()
        ime_input_ref.current?.focus({ preventScroll: true })
    }

    const handle_ime_key_down = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (!is_connected) return
        if (is_composing_ref.current || event.nativeEvent.isComposing) return
        const handled = pty_controller.send_key_event(
            {
                key: event.key,
                keyCode: event.keyCode,
                ctrlKey: event.ctrlKey,
                altKey: event.altKey,
                metaKey: event.metaKey,
                shiftKey: event.shiftKey,
                isComposing: event.nativeEvent.isComposing
            },
            has_active_selection_inside(viewport_ref.current),
            false
        )
        if (handled) {
            event.preventDefault()
        }
    }

    const handle_ime_change = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        const native_event = event.nativeEvent as InputEvent
        if (
            is_composing_ref.current ||
            native_event.isComposing ||
            native_event.inputType === "insertCompositionText"
        ) {
            return
        }
        const text = event.currentTarget.value
        event.currentTarget.value = ""
        if (!is_connected || !text) return
        pty_controller.send(text)
    }

    const handle_composition_start = () => {
        is_composing_ref.current = true
        sync_ime_anchor()
    }

    const handle_composition_end = (event: React.CompositionEvent<HTMLTextAreaElement>) => {
        is_composing_ref.current = false
        const text = event.currentTarget.value || event.data
        event.currentTarget.value = ""
        if (!is_connected || !text) return
        pty_controller.send(text)
    }

    const handle_paste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
        if (!is_connected) return
        const text = event.clipboardData.getData("text")
        if (!text) return
        event.preventDefault()
        pty_controller.send_paste(text)
    }

    const handle_wheel = (event: React.WheelEvent<HTMLDivElement>) => {
        if (!is_connected) return
        if (Math.abs(event.deltaY) < 4) return
        if (!pty_controller.is_mouse_wheel_capture_active()) return

        event.preventDefault()
        const now = performance.now()
        if (now - last_wheel_ms_ref.current < WHEEL_THROTTLE_MS) return
        last_wheel_ms_ref.current = now

        pty_controller.send_wheel(event.deltaY < 0 ? "up" : "down")
    }

    const is_alternate = snapshot.buffer_type === "alternate"
    const show_jump_to_bottom = !is_alternate && scroll_follow.mode === "detached"
    const has_unread_output = show_jump_to_bottom && scroll_follow.has_unread

    return (
        <div ref={wrapper_ref} className="relative w-full h-full min-h-0">
            <span
                ref={ruler_ref}
                aria-hidden="true"
                style={{
                    fontSize: `${TERMINAL_FONT_SIZE}px`,
                    lineHeight: TERMINAL_LINE_HEIGHT
                }}
                className="pointer-events-none fixed top-[-9999px] left-0 whitespace-pre font-mono opacity-0"
            >
                MMMMMMMMMM
            </span>

            {/* Hidden editable textarea anchored near the cursor to enable native CJK/IME input */}
            <textarea
                ref={ime_input_ref}
                aria-label="Terminal input"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                rows={1}
                onKeyDown={handle_ime_key_down}
                onChange={handle_ime_change}
                onCompositionStart={handle_composition_start}
                onCompositionEnd={handle_composition_end}
                onPaste={handle_paste}
                onFocus={() => {
                    set_is_focused(true)
                    sync_ime_anchor()
                }}
                onBlur={() => {
                    set_is_focused(false)
                    is_composing_ref.current = false
                }}
                style={{
                    fontSize: `${TERMINAL_FONT_SIZE}px`,
                    lineHeight: TERMINAL_LINE_HEIGHT
                }}
                className="absolute left-3 bottom-3 w-px h-5 opacity-0 pointer-events-none resize-none overflow-hidden border-0 p-0 m-0 outline-none bg-transparent text-transparent caret-transparent"
            />

            <div
                ref={attach_viewport}
                onClick={handle_viewport_click}
                onScroll={handle_scroll}
                onWheel={handle_wheel}
                style={{
                    fontSize: `${TERMINAL_FONT_SIZE}px`,
                    lineHeight: TERMINAL_LINE_HEIGHT
                }}
                className={`w-full h-full overflow-y-auto overscroll-contain select-text font-mono outline-none ${padding_className} ${
                    is_alternate
                        ? "overflow-x-auto whitespace-pre"
                        : "overflow-x-hidden whitespace-pre-wrap wrap-break-word"
                }`}
            >
                {snapshot.lines.length === 0 ? (
                    empty_title ? (
                        <EmptyState title={empty_title} className="h-full font-mono" />
                    ) : null
                ) : (
                    snapshot.lines.map((line) => (
                        <TerminalLine
                            key={line.id}
                            line={line}
                            is_focused={is_focused && line.has_cursor === true}
                            cursor_ref={cursor_span_ref}
                        />
                    ))
                )}
            </div>

            <Transition
                show={show_jump_to_bottom}
                duration={150}
                easing="cubic-bezier(0.2, 0, 0, 1)"
                enter_from={JUMP_BUTTON_ENTER_FROM}
                enter_to={JUMP_BUTTON_ENTER_TO}
                mount_on_init={false}
                unmount_on_exit={true}
                className={
                    show_jump_to_bottom ? "absolute right-3 bottom-3" : "absolute right-3 bottom-3 pointer-events-none"
                }
            >
                <Button
                    variant="unstyled"
                    motion="glass"
                    click_effect={button_effects.nudge(0, 5)}
                    onClick={scroll_to_bottom}
                    title={has_unread_output ? "Jump to new output" : "Scroll to bottom"}
                    aria-label={has_unread_output ? "Jump to new output" : "Scroll to bottom"}
                    className="size-8 rounded-full bg-ui-surface-sheet backdrop-blur-md border border-ui-separator text-foreground shadow-ui-drop-sm hover:bg-ui-surface"
                >
                    <span className="relative inline-flex size-7.5 items-center justify-center">
                        <ArrowDown className="size-4" />
                        {has_unread_output && (
                            <span className="absolute top-0 right-0 size-2 rounded-full bg-foreground ring-2 ring-background" />
                        )}
                    </span>
                </Button>
            </Transition>
        </div>
    )
}

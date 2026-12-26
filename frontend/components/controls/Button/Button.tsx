"use client"

import { useEffect, useRef } from "react"
import { HapticContainer } from "../../feedback/HapticContainer"
import { join_classes } from "../../utils"
import { run_button_effect } from "./button_effects"
import { ButtonMotionEngine } from "./button_motion"

import type { CSSProperties, ComponentPropsWithRef, FocusEvent, KeyboardEvent, MouseEvent, PointerEvent } from "react"
import type { ButtonEffect, ButtonEffectHandle } from "./button_effects"
import type { ButtonMotion } from "./button_motion"

export type ButtonVariant = "unstyled" | "primary" | "secondary" | "outline" | "ghost" | "destructive"
export type ButtonSize = "auto" | "xs" | "sm" | "md" | "icon"
export type ButtonShape = "none" | "rounded" | "pill"

export type ButtonProps = ComponentPropsWithRef<"button"> & {
    variant?: ButtonVariant
    size?: ButtonSize
    shape?: ButtonShape
    motion?: ButtonMotion
    click_effect?: ButtonEffect
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
    unstyled: "",
    primary: "bg-ui-fill-solid text-ui-label-inverse hover:opacity-90 disabled:opacity-45 disabled:pointer-events-none",
    secondary:
        "border border-ui-border bg-ui-fill-subtle text-ui-label hover:bg-ui-fill-hover disabled:opacity-45 disabled:pointer-events-none",
    outline:
        "border border-ui-border bg-transparent text-ui-label hover:bg-ui-fill-subtle disabled:opacity-45 disabled:pointer-events-none",
    ghost: "bg-transparent text-ui-label-secondary hover:bg-ui-fill-subtle hover:text-ui-label-strong disabled:opacity-35 disabled:pointer-events-none",
    destructive:
        "border border-ui-destructive/20 bg-transparent text-ui-destructive hover:bg-ui-destructive/10 disabled:opacity-45 disabled:pointer-events-none"
}

const SIZE_CLASS: Record<ButtonSize, string> = {
    auto: "",
    xs: "gap-1.5 px-2.5 py-1 text-xs font-medium",
    sm: "gap-1.5 px-3.5 py-1.5 text-xs font-semibold",
    md: "gap-2 px-4 py-2 text-xs font-medium",
    icon: "size-8"
}

const SHAPE_CLASS: Record<ButtonShape, string> = {
    none: "",
    rounded: "rounded-xl",
    pill: "rounded-full"
}

const GLASS_HIGHLIGHT_STYLE: CSSProperties = {
    background: "var(--ui-glass-gradient-raised)",
    boxShadow: "var(--ui-edge-highlight), var(--ui-edge-shade), var(--ui-edge-ring)"
}

/** Interactive button primitive with spring motion feedback, click effects, iOS native switch haptics, and optional semantic variants. */
function Button({
    children,
    className,
    type = "button",
    variant = "unstyled",
    size = "auto",
    shape,
    motion = "press",
    click_effect,
    ref,
    onClick,
    onPointerEnter,
    onPointerMove,
    onPointerLeave,
    onPointerDown,
    onKeyDown,
    onKeyUp,
    onBlur,
    ...props
}: ButtonProps) {
    const resolved_shape = shape ?? (variant !== "unstyled" ? "rounded" : "none")
    const has_click_effect = Boolean(click_effect)
    const button_el_ref = useRef<HTMLButtonElement | null>(null)
    const highlight_el_ref = useRef<HTMLSpanElement | null>(null)
    const content_el_ref = useRef<HTMLSpanElement | null>(null)
    const engine_ref = useRef<ButtonMotionEngine | null>(null)
    const effect_handle_ref = useRef<ButtonEffectHandle | null>(null)

    const get_engine = (): ButtonMotionEngine | null => {
        if (motion === "none" || props.disabled) return null
        if (!engine_ref.current) {
            engine_ref.current = new ButtonMotionEngine(motion)
        }
        engine_ref.current.set_mode(motion)
        engine_ref.current.set_elements(button_el_ref.current, highlight_el_ref.current)
        return engine_ref.current
    }

    useEffect(() => {
        const engine = engine_ref.current
        if (!engine) return
        if (motion === "none" || props.disabled) {
            engine.reset()
            return
        }
        engine.set_mode(motion)
        engine.set_elements(button_el_ref.current, highlight_el_ref.current)
    }, [motion, props.disabled])

    useEffect(() => {
        if (has_click_effect && !props.disabled) return
        effect_handle_ref.current?.cancel()
        effect_handle_ref.current = null
    }, [has_click_effect, props.disabled])

    useEffect(() => {
        return () => {
            effect_handle_ref.current?.cancel()
            effect_handle_ref.current = null
            engine_ref.current?.dispose()
            engine_ref.current = null
        }
    }, [])

    const attach_button_ref = (node: HTMLButtonElement | null) => {
        button_el_ref.current = node
        engine_ref.current?.set_elements(node, highlight_el_ref.current)
        if (typeof ref === "function") {
            const cleanup = ref(node)
            if (typeof cleanup === "function") {
                return () => {
                    button_el_ref.current = null
                    engine_ref.current?.set_elements(null, highlight_el_ref.current)
                    cleanup()
                }
            }
            return
        }
        if (ref) {
            ref.current = node
        }
    }

    const attach_highlight_ref = (node: HTMLSpanElement | null) => {
        highlight_el_ref.current = node
        engine_ref.current?.set_elements(button_el_ref.current, node)
    }

    const handle_click = (event: MouseEvent<HTMLButtonElement>) => {
        onClick?.(event)
        if (props.disabled || !click_effect || !content_el_ref.current) return
        if (effect_handle_ref.current?.is_running()) return
        effect_handle_ref.current?.cancel()
        const handle = run_button_effect(content_el_ref.current, click_effect, () => {
            if (effect_handle_ref.current === handle) {
                effect_handle_ref.current = null
            }
        })
        effect_handle_ref.current = handle
    }

    const handle_pointer_enter = (event: PointerEvent<HTMLButtonElement>) => {
        onPointerEnter?.(event)
        get_engine()?.handle_pointer_enter(event.pointerType)
    }

    const handle_pointer_move = (event: PointerEvent<HTMLButtonElement>) => {
        onPointerMove?.(event)
        get_engine()?.handle_pointer_move_hover(event.clientX, event.clientY, event.pointerType)
    }

    const handle_pointer_leave = (event: PointerEvent<HTMLButtonElement>) => {
        onPointerLeave?.(event)
        engine_ref.current?.handle_pointer_leave(event.pointerType)
    }

    const handle_pointer_down = (event: PointerEvent<HTMLButtonElement>) => {
        onPointerDown?.(event)
        get_engine()?.handle_pointer_down(
            event.pointerId,
            event.pointerType,
            event.button,
            event.clientX,
            event.clientY,
            event.timeStamp
        )
    }

    const handle_key_down = (event: KeyboardEvent<HTMLButtonElement>) => {
        onKeyDown?.(event)
        get_engine()?.handle_key_down(event.key, event.repeat)
    }

    const handle_key_up = (event: KeyboardEvent<HTMLButtonElement>) => {
        onKeyUp?.(event)
        engine_ref.current?.handle_key_up(event.key)
    }

    const handle_blur = (event: FocusEvent<HTMLButtonElement>) => {
        onBlur?.(event)
        engine_ref.current?.handle_blur()
    }

    return (
        <button
            {...props}
            type={type}
            ref={attach_button_ref}
            onClick={handle_click}
            onPointerEnter={handle_pointer_enter}
            onPointerMove={handle_pointer_move}
            onPointerLeave={handle_pointer_leave}
            onPointerDown={handle_pointer_down}
            onKeyDown={handle_key_down}
            onKeyUp={handle_key_up}
            onBlur={handle_blur}
            className={join_classes(
                "relative inline-flex items-center justify-center cursor-pointer transition-[color,background-color,border-color,opacity] duration-150",
                motion === "glass" && "isolate",
                VARIANT_CLASS[variant],
                SIZE_CLASS[size],
                SHAPE_CLASS[resolved_shape],
                className
            )}
        >
            {motion === "glass" && (
                <span
                    ref={attach_highlight_ref}
                    aria-hidden="true"
                    style={GLASS_HIGHLIGHT_STYLE}
                    className="pointer-events-none absolute inset-0 -z-1 rounded-[inherit] opacity-0"
                />
            )}
            <HapticContainer disabled={props.disabled}>
                <span aria-hidden="true" className="absolute inset-0" />
                {has_click_effect ? (
                    <span ref={content_el_ref} className="inline-flex items-center justify-center gap-[inherit]">
                        {children}
                    </span>
                ) : (
                    children
                )}
            </HapticContainer>
        </button>
    )
}

export { Button }

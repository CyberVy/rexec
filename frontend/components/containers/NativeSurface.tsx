"use client"

import { useEffect, useLayoutEffect, useRef } from "react"
import { ios_uikit } from "@/infra"
import { join_classes } from "../utils"

import type { CSSProperties, ReactNode, RefObject } from "react"
import type {
    UIKitAnchor,
    UIKitNodeStyle,
    UIKitRect,
    UIKitSizeMode,
    UIKitSpace,
    UIKitTransition,
    UIKitViewEvent,
    UIKitViewKind,
    UIKitViewProps,
    UIKitViewSyncParams,
    UIKitViewportPlacement
} from "@/infra"

export interface UseNativeSurfaceOptions<K extends UIKitViewKind = UIKitViewKind> {
    id: string
    kind: K
    enabled: boolean
    space?: UIKitSpace
    target_ref?: RefObject<Element | null>
    rect?: UIKitRect | null
    placement?: UIKitViewportPlacement | null
    size_mode?: UIKitSizeMode
    anchor?: UIKitAnchor
    style?: UIKitNodeStyle
    transition?: UIKitTransition
    enter_transition?: UIKitTransition | null
    exit_transition?: UIKitTransition
    exit_style?: UIKitNodeStyle
    props: UIKitViewProps<K>
    on_event?: (event: UIKitViewEvent<K>) => boolean | void
}

export interface NativeSurfaceProps<K extends UIKitViewKind = UIKitViewKind> extends Omit<
    UseNativeSurfaceOptions<K>,
    "target_ref" | "enabled"
> {
    enabled?: boolean
    className?: string
    anchor_style?: CSSProperties
    children?: ReactNode
    fallback?: ReactNode
}

function round_half(value: number): number {
    return Math.round(value * 2) / 2
}

function normalize_rect(rect: UIKitRect): UIKitRect {
    return {
        x: round_half(rect.x),
        y: round_half(rect.y),
        width: Math.max(0, round_half(rect.width)),
        height: Math.max(0, round_half(rect.height))
    }
}

function is_usable_rect(rect: UIKitRect, size_mode: UIKitSizeMode): boolean {
    if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return false
    if (size_mode === "intrinsic") return true
    if (size_mode === "intrinsic-width") return rect.height > 0
    if (size_mode === "intrinsic-height") return rect.width > 0
    return rect.width > 0 && rect.height > 0
}

/**
 * Synchronizes a declarative UIKit hosted view with a native viewport `placement`,
 * an explicit manual `rect`, or a measured DOM anchor (`target_ref`), in `viewport`
 * or `document` space.
 */
export function useNativeSurface<K extends UIKitViewKind>({
    id,
    kind,
    enabled,
    space = "viewport",
    target_ref,
    rect,
    placement,
    size_mode = "exact",
    anchor = "center",
    style,
    transition,
    enter_transition,
    exit_transition,
    exit_style,
    props,
    on_event
}: UseNativeSurfaceOptions<K>): void {
    const active = enabled && ios_uikit.views.supports(kind)

    const on_event_ref = useRef(on_event)
    const exit_transition_ref = useRef(exit_transition)
    const exit_style_ref = useRef(exit_style)
    const last_snapshot_ref = useRef("")
    const latest_sync_ref = useRef<UIKitViewSyncParams<K> | null>(null)
    const mounted_ref = useRef<{
        id: string
        kind: UIKitViewKind
        unsubscribe: () => void
        synced: boolean
    } | null>(null)
    const latest_config_ref = useRef({
        id,
        kind,
        space,
        target_ref,
        rect,
        placement,
        size_mode,
        anchor,
        style,
        transition,
        enter_transition,
        props
    })

    const teardown_mounted = useRef(
        (should_remove_node: boolean, transition_spec?: UIKitTransition, style_spec?: UIKitNodeStyle) => {
            const current = mounted_ref.current
            if (!current) return
            current.unsubscribe()
            mounted_ref.current = null
            last_snapshot_ref.current = ""
            latest_sync_ref.current = null
            if (current.synced && should_remove_node) {
                ios_uikit.views
                    .remove({ id: current.id, transition: transition_spec, to_style: style_spec })
                    .catch(() => {})
            }
        }
    )

    const dispatch_sync = useRef((use_transition: boolean) => {
        const cfg = latest_config_ref.current
        const active_placement = cfg.space === "viewport" ? (cfg.placement ?? undefined) : undefined

        let resolved_rect: UIKitRect | undefined
        if (!active_placement) {
            const raw_rect =
                cfg.rect ?? (cfg.target_ref?.current ? ios_uikit.measure_rect(cfg.target_ref.current, cfg.space) : null)
            if (!raw_rect) return
            resolved_rect = normalize_rect(raw_rect)
            if (!is_usable_rect(resolved_rect, cfg.size_mode)) return
        }

        const snapshot = JSON.stringify({
            id: cfg.id,
            kind: cfg.kind,
            space: cfg.space,
            rect: resolved_rect ?? null,
            placement: active_placement ?? null,
            size_mode: cfg.size_mode,
            anchor: cfg.anchor,
            style: cfg.style ?? null,
            props: cfg.props
        })
        if (last_snapshot_ref.current === snapshot) return
        last_snapshot_ref.current = snapshot

        const is_first_sync = !mounted_ref.current?.synced
        const resolved_transition = !use_transition
            ? undefined
            : is_first_sync && cfg.enter_transition !== undefined
              ? (cfg.enter_transition ?? undefined)
              : cfg.transition

        const payload: UIKitViewSyncParams<K> = {
            id: cfg.id,
            kind: cfg.kind,
            space: cfg.space,
            rect: resolved_rect,
            placement: active_placement,
            size_mode: cfg.size_mode,
            anchor: cfg.anchor,
            style: cfg.style,
            transition: resolved_transition,
            props: cfg.props
        }
        latest_sync_ref.current = payload
        if (mounted_ref.current) {
            mounted_ref.current.synced = true
        }
        ios_uikit.views.sync(payload).catch(() => {})
    })

    // Single layout effect owns teardown -> subscribe -> sync in strict causal order so
    // id/kind changes never race and exit_transition/exit_style come directly from the commit.
    useLayoutEffect(() => {
        on_event_ref.current = on_event
        exit_transition_ref.current = exit_transition
        exit_style_ref.current = exit_style
        latest_config_ref.current = {
            id,
            kind,
            space,
            target_ref,
            rect,
            placement,
            size_mode,
            anchor,
            style,
            transition,
            enter_transition,
            props
        }

        const prev = mounted_ref.current
        if (prev && (!active || prev.id !== id || prev.kind !== kind)) {
            teardown_mounted.current(!active || prev.id !== id, exit_transition, exit_style)
        }

        if (!active) return

        if (!mounted_ref.current) {
            const unsubscribe = ios_uikit.views.on_event<K>(id, (event) => {
                const accepted = on_event_ref.current?.(event)
                if (accepted === false && latest_sync_ref.current) {
                    ios_uikit.views.sync({ ...latest_sync_ref.current, transition: undefined }).catch(() => {})
                }
            })
            mounted_ref.current = { id, kind, unsubscribe, synced: false }
        }

        dispatch_sync.current(true)
    })

    useLayoutEffect(() => {
        return () => {
            teardown_mounted.current(true, exit_transition_ref.current, exit_style_ref.current)
        }
    }, [])

    useEffect(() => {
        if (!active || placement != null || rect != null) return
        const element = target_ref?.current
        if (!element) return

        const resync_geometry = () => {
            dispatch_sync.current(false)
        }

        const resize_observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resync_geometry) : null
        resize_observer?.observe(element)
        if (space === "document" && typeof document !== "undefined") {
            resize_observer?.observe(document.documentElement)
        }

        window.addEventListener("resize", resync_geometry)
        window.addEventListener("orientationchange", resync_geometry)

        return () => {
            resize_observer?.disconnect()
            window.removeEventListener("resize", resync_geometry)
            window.removeEventListener("orientationchange", resync_geometry)
        }
    }, [active, placement, rect, space, target_ref])
}

/**
 * Declarative wrapper that renders an invisible CSS layout anchor when the target
 * iOS UIKit view is available (or runs headless when a `placement` or explicit `rect`
 * is given), and falls back cleanly to web UI otherwise.
 */
function NativeSurface<K extends UIKitViewKind>({
    id,
    kind,
    enabled = true,
    space = "viewport",
    rect,
    placement,
    size_mode = "exact",
    anchor = "center",
    style,
    transition,
    enter_transition,
    exit_transition,
    exit_style,
    props,
    on_event,
    className,
    anchor_style,
    children,
    fallback
}: NativeSurfaceProps<K>) {
    const anchor_ref = useRef<HTMLDivElement | null>(null)
    const is_native_active = enabled && ios_uikit.views.supports(kind)
    const is_headless = placement != null || rect != null

    useNativeSurface({
        id,
        kind,
        enabled: is_native_active,
        space,
        target_ref: is_headless ? undefined : anchor_ref,
        rect,
        placement,
        size_mode,
        anchor,
        style,
        transition,
        enter_transition,
        exit_transition,
        exit_style,
        props,
        on_event
    })

    if (!is_native_active) {
        return <>{fallback !== undefined ? fallback : children}</>
    }

    if (is_headless) {
        return null
    }

    return (
        <div
            ref={anchor_ref}
            aria-hidden="true"
            style={anchor_style}
            className={join_classes("invisible pointer-events-none select-none", className)}
        >
            {children}
        </div>
    )
}

export { NativeSurface }

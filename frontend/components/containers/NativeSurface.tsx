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
    UIKitTransition,
    UIKitViewEvent,
    UIKitViewKind,
    UIKitViewProps,
    UIKitViewSyncParams,
    UIKitViewportPlacement
} from "@/infra"

interface UseNativeSurfaceBase<K extends UIKitViewKind> {
    id: string
    kind: K
    enabled: boolean
    size_mode?: UIKitSizeMode
    style?: UIKitNodeStyle
    transition?: UIKitTransition
    enter_transition?: UIKitTransition | null
    exit_transition?: UIKitTransition
    exit_style?: UIKitNodeStyle
    props: UIKitViewProps<K>
    on_event?: (event: UIKitViewEvent<K>) => boolean | void
}

export interface UseViewportNativeSurfaceOptions<
    K extends UIKitViewKind = UIKitViewKind
> extends UseNativeSurfaceBase<K> {
    space: "viewport"
    placement: UIKitViewportPlacement
}

export interface UseDocumentNativeSurfaceOptions<
    K extends UIKitViewKind = UIKitViewKind
> extends UseNativeSurfaceBase<K> {
    space: "document"
    target_ref?: RefObject<Element | null>
    rect?: UIKitRect | null
    anchor?: UIKitAnchor
}

export type UseNativeSurfaceOptions<K extends UIKitViewKind = UIKitViewKind> =
    | UseViewportNativeSurfaceOptions<K>
    | UseDocumentNativeSurfaceOptions<K>

interface NativeSurfaceBaseProps<K extends UIKitViewKind> extends Omit<UseNativeSurfaceBase<K>, "enabled"> {
    enabled?: boolean
    fallback?: ReactNode
}

export interface ViewportNativeSurfaceProps<K extends UIKitViewKind = UIKitViewKind> extends NativeSurfaceBaseProps<K> {
    space: "viewport"
    placement: UIKitViewportPlacement
}

export interface DocumentNativeSurfaceProps<K extends UIKitViewKind = UIKitViewKind> extends NativeSurfaceBaseProps<K> {
    space: "document"
    rect?: UIKitRect | null
    anchor?: UIKitAnchor
    className?: string
    anchor_style?: CSSProperties
    children?: ReactNode
}

export type NativeSurfaceProps<K extends UIKitViewKind = UIKitViewKind> =
    | ViewportNativeSurfaceProps<K>
    | DocumentNativeSurfaceProps<K>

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
 * Synchronizes a declarative UIKit hosted view:
 * - `space: "viewport"`: native `placement` resolved against `overlayView.bounds` & safe area.
 *   DOM measurement is intentionally disallowed here because iOS keyboard pan, rubber-banding,
 *   and per-frame JS-to-native IPC cause coordinate drift and lag.
 * - `space: "document"`: DOM-anchored (`target_ref`) or explicit `rect` hosted in `webView.scrollView`.
 *   Document coordinates stay invariant under scroll/keyboard pan, and UIKit drives scrolling natively.
 */
export function useNativeSurface<K extends UIKitViewKind>(options: UseNativeSurfaceOptions<K>): void {
    const {
        id,
        kind,
        enabled,
        space,
        size_mode = "exact",
        style,
        transition,
        enter_transition,
        exit_transition,
        exit_style,
        props,
        on_event
    } = options
    const placement = space === "viewport" ? options.placement : undefined
    const target_ref = space === "document" ? options.target_ref : undefined
    const rect = space === "document" ? options.rect : undefined
    const anchor = space === "document" ? (options.anchor ?? "center") : "center"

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
        placement,
        target_ref,
        rect,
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
        const is_first_sync = !mounted_ref.current?.synced
        const resolved_transition = !use_transition
            ? undefined
            : is_first_sync && cfg.enter_transition !== undefined
              ? (cfg.enter_transition ?? undefined)
              : cfg.transition

        let payload: UIKitViewSyncParams<K>
        let snapshot: string

        if (cfg.space === "viewport") {
            if (!cfg.placement) return
            snapshot = JSON.stringify({
                id: cfg.id,
                kind: cfg.kind,
                space: cfg.space,
                placement: cfg.placement,
                size_mode: cfg.size_mode,
                style: cfg.style ?? null,
                props: cfg.props
            })
            if (last_snapshot_ref.current === snapshot) return
            payload = {
                id: cfg.id,
                kind: cfg.kind,
                space: "viewport",
                placement: cfg.placement,
                size_mode: cfg.size_mode,
                style: cfg.style,
                transition: resolved_transition,
                props: cfg.props
            }
        } else {
            const raw_rect =
                cfg.rect ??
                (cfg.target_ref?.current ? ios_uikit.measure_rect(cfg.target_ref.current, "document") : null)
            if (!raw_rect) return
            const resolved_rect = normalize_rect(raw_rect)
            if (!is_usable_rect(resolved_rect, cfg.size_mode)) return

            snapshot = JSON.stringify({
                id: cfg.id,
                kind: cfg.kind,
                space: cfg.space,
                rect: resolved_rect,
                size_mode: cfg.size_mode,
                anchor: cfg.anchor,
                style: cfg.style ?? null,
                props: cfg.props
            })
            if (last_snapshot_ref.current === snapshot) return
            payload = {
                id: cfg.id,
                kind: cfg.kind,
                space: "document",
                rect: resolved_rect,
                size_mode: cfg.size_mode,
                anchor: cfg.anchor,
                style: cfg.style,
                transition: resolved_transition,
                props: cfg.props
            }
        }

        last_snapshot_ref.current = snapshot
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
            placement,
            target_ref,
            rect,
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
        if (!active || space !== "document" || rect != null) return
        const element = target_ref?.current
        if (!element) return

        const resync_geometry = () => {
            dispatch_sync.current(false)
        }

        const resize_observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resync_geometry) : null
        resize_observer?.observe(element)
        if (typeof document !== "undefined") {
            resize_observer?.observe(document.documentElement)
        }

        window.addEventListener("resize", resync_geometry, { passive: true })
        window.addEventListener("orientationchange", resync_geometry, { passive: true })

        return () => {
            resize_observer?.disconnect()
            window.removeEventListener("resize", resync_geometry)
            window.removeEventListener("orientationchange", resync_geometry)
        }
    }, [active, rect, space, target_ref])
}

/**
 * Declarative UIKit surface wrapper:
 * - `space="viewport"`: runs headless via native `placement`, falling back to `fallback` when unavailable.
 * - `space="document"`: renders an invisible CSS layout anchor in the root document (or runs headless with `rect`),
 *   falling back to `fallback ?? children` when unavailable.
 */
function NativeSurface<K extends UIKitViewKind>(props: NativeSurfaceProps<K>) {
    const anchor_ref = useRef<HTMLDivElement | null>(null)
    const enabled = props.enabled ?? true
    const is_native_active = enabled && ios_uikit.views.supports(props.kind)

    useNativeSurface(
        props.space === "viewport"
            ? {
                  id: props.id,
                  kind: props.kind,
                  enabled: is_native_active,
                  space: "viewport",
                  placement: props.placement,
                  size_mode: props.size_mode,
                  style: props.style,
                  transition: props.transition,
                  enter_transition: props.enter_transition,
                  exit_transition: props.exit_transition,
                  exit_style: props.exit_style,
                  props: props.props,
                  on_event: props.on_event
              }
            : {
                  id: props.id,
                  kind: props.kind,
                  enabled: is_native_active,
                  space: "document",
                  target_ref: props.rect != null ? undefined : anchor_ref,
                  rect: props.rect,
                  size_mode: props.size_mode,
                  anchor: props.anchor,
                  style: props.style,
                  transition: props.transition,
                  enter_transition: props.enter_transition,
                  exit_transition: props.exit_transition,
                  exit_style: props.exit_style,
                  props: props.props,
                  on_event: props.on_event
              }
    )

    if (props.space === "viewport") {
        return is_native_active ? null : <>{props.fallback ?? null}</>
    }

    if (!is_native_active) {
        return <>{props.fallback !== undefined ? props.fallback : props.children}</>
    }

    if (props.rect != null) {
        return null
    }

    return (
        <div
            ref={anchor_ref}
            aria-hidden="true"
            style={props.anchor_style}
            className={join_classes("invisible pointer-events-none select-none", props.className)}
        >
            {props.children}
        </div>
    )
}

export { NativeSurface }

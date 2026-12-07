import { handle_ios_ipc, has_ios_capability, ios_ipc_call } from "./ios_ipc"

const UIKIT_CAPABILITY_PREFIX = "uikit_"
const UIKIT_SYNC_TYPE = "uikit.sync"
const UIKIT_BATCH_TYPE = "uikit.batch"
const UIKIT_REMOVE_TYPE = "uikit.remove"
const UIKIT_PRESENT_TYPE = "uikit.present"
const UIKIT_DISMISS_TYPE = "uikit.dismiss"
const UIKIT_TRIGGER_TYPE = "uikit.trigger"
const UIKIT_EVENT_TYPE = "uikit.event"

// ============================================================================
// Geometry, Style & Resource Primitives
// ============================================================================

export interface UIKitRect {
    x: number
    y: number
    width: number
    height: number
}

export type UIKitSpace = "viewport" | "document"

export type UIKitSizeMode = "exact" | "intrinsic" | "intrinsic-width" | "intrinsic-height"

export type UIKitAnchor =
    | "center"
    | "top-left"
    | "top-center"
    | "top-right"
    | "left-center"
    | "right-center"
    | "bottom-left"
    | "bottom-center"
    | "bottom-right"

export type UIKitSafeAreaEdge = "top" | "bottom" | "left" | "right"

export interface UIKitEdgeInsets {
    top?: number
    bottom?: number
    left?: number
    right?: number
}

export interface UIKitSize {
    width?: number
    height?: number
}

/**
 * Declarative viewport-space layout resolved natively against `overlayView.bounds`
 * and `safeAreaInsets` (immune to virtual keyboard viewport shrinking and DOM transforms).
 */
export interface UIKitViewportPlacement {
    anchor: UIKitAnchor
    insets?: UIKitEdgeInsets
    /** Safe-area edges to include. A numeric value adds extra inset only when that edge's safe area > 0. */
    safe_area?: Partial<Record<UIKitSafeAreaEdge, boolean | number>>
    size?: UIKitSize
}

export interface UIKitTransform {
    x?: number
    y?: number
    scale?: number
    rotation?: number
}

export interface UIKitNodeStyle {
    opacity?: number
    interactive?: boolean
    z_index?: number
    transform?: UIKitTransform
    clip_rect?: UIKitRect
}

export type UIKitEasing =
    | "ease_out"
    | "ease_in_out"
    | "linear"
    | "spring"
    | [number, number, number, number]
    | { type: "spring"; damping?: number; velocity?: number }

export interface UIKitTransition {
    duration: number
    easing?: UIKitEasing
    from_style?: UIKitNodeStyle
}

export type UIKitDynamicColor = string | { light: string; dark: string }

export type UIKitSymbolWeight =
    | "ultra_light"
    | "thin"
    | "light"
    | "regular"
    | "medium"
    | "semibold"
    | "bold"
    | "heavy"
    | "black"

export type UIKitSymbolScale = "small" | "medium" | "large"

export type UIKitSymbolSpec =
    | string
    | {
          name: string
          point_size?: number
          weight?: UIKitSymbolWeight
          scale?: UIKitSymbolScale
          color?: UIKitDynamicColor
      }

export type UIKitHapticStyle =
    | "light"
    | "medium"
    | "heavy"
    | "soft"
    | "rigid"
    | "selection"
    | "success"
    | "warning"
    | "error"

// ============================================================================
// Built-in Widget, Modal & Action Prop Contracts
// ============================================================================

export interface UIKitTabBarItem {
    id: string
    label?: string
    icon?: UIKitSymbolSpec
    badge?: string
}

export interface UIKitTabBarProps {
    items: UIKitTabBarItem[]
    active_id?: string | null
    tint_color?: UIKitDynamicColor | null
    unselected_color?: UIKitDynamicColor | null
    haptic?: boolean | UIKitHapticStyle
}

export interface UIKitSegmentedItem {
    id: string
    label?: string
    icon?: UIKitSymbolSpec
    disabled?: boolean
}

export interface UIKitSegmentedControlProps {
    items: UIKitSegmentedItem[]
    active_id?: string | null
    active_color?: UIKitDynamicColor | null
    tint_color?: UIKitDynamicColor | null
    apportions_by_content?: boolean
    haptic?: boolean | UIKitHapticStyle
}

export interface UIKitMenuItem {
    key: string
    label: string
    description?: string
    icon?: UIKitSymbolSpec
    disabled?: boolean
    tone?: "default" | "destructive"
    selected?: boolean
    children?: UIKitMenuItem[]
}

export interface UIKitMenuSection {
    title?: string
    items: UIKitMenuItem[]
}

export interface UIKitMenuButtonProps {
    title?: string
    selected_key?: string
    sections: UIKitMenuSection[]
    transparent?: boolean
    disabled?: boolean
    label?: string
    icon?: UIKitSymbolSpec
    style?: "plain" | "tinted" | "filled" | "gray"
    tint_color?: UIKitDynamicColor | null
    haptic?: boolean | UIKitHapticStyle
}

export interface UIKitAlertAction {
    key: string
    label: string
    style?: "default" | "cancel" | "destructive"
    disabled?: boolean
    disable_when_empty?: boolean
    preferred?: boolean
    is_cancel_result?: boolean
}

export interface UIKitAlertTextField {
    placeholder?: string
    initial_value?: string
    secure?: boolean
    keyboard_type?: "default" | "url" | "email" | "number" | "decimal" | "search"
}

export interface UIKitAlertPresentProps {
    title?: string
    message?: string
    actions: UIKitAlertAction[]
    text_fields?: UIKitAlertTextField[]
}

export interface UIKitAlertPresentResult {
    cancelled: boolean
    action_key?: string
    text_values?: string[]
}

export interface UIKitMenuPresentProps {
    selected_key?: string
    sections: UIKitMenuSection[]
    hide_arrow?: boolean
    haptic?: boolean | UIKitHapticStyle
}

export interface UIKitMenuPresentResult {
    cancelled: boolean
    key?: string
}

// ============================================================================
// Type Registries (Single Source of Truth for Kinds, Props, Events & Results)
// ============================================================================

export interface UIKitViewRegistry {
    tab_bar: {
        props: UIKitTabBarProps
        events: { select: { id: string } }
    }
    segmented_control: {
        props: UIKitSegmentedControlProps
        events: { select: { id: string } }
    }
    menu_button: {
        props: UIKitMenuButtonProps
        events: { select: { key: string } }
    }
}

export interface UIKitModalRegistry {
    alert: {
        props: UIKitAlertPresentProps
        result: UIKitAlertPresentResult
    }
    action_sheet: {
        props: UIKitAlertPresentProps
        result: UIKitAlertPresentResult
    }
    menu: {
        props: UIKitMenuPresentProps
        result: UIKitMenuPresentResult
    }
}

export interface UIKitActionRegistry {
    haptic: {
        props: { style?: UIKitHapticStyle }
    }
}

export type UIKitViewKind = keyof UIKitViewRegistry
export type UIKitModalKind = keyof UIKitModalRegistry
export type UIKitActionKind = keyof UIKitActionRegistry
export type UIKitCapabilityKind = UIKitViewKind | UIKitModalKind | UIKitActionKind

export type UIKitViewProps<K extends UIKitViewKind> = UIKitViewRegistry[K]["props"]
export type UIKitViewEventName<K extends UIKitViewKind> = keyof UIKitViewRegistry[K]["events"] & string
export type UIKitViewEvent<K extends UIKitViewKind> = {
    [E in UIKitViewEventName<K>]: {
        type: E
        payload: UIKitViewRegistry[K]["events"][E]
    }
}[UIKitViewEventName<K>]

interface UIKitViewSyncBase<K extends UIKitViewKind> {
    id: string
    kind: K
    size_mode?: UIKitSizeMode
    style?: UIKitNodeStyle
    transition?: UIKitTransition
    props: UIKitViewProps<K>
}

export interface UIKitViewportViewSyncParams<K extends UIKitViewKind = UIKitViewKind> extends UIKitViewSyncBase<K> {
    space: "viewport"
    placement: UIKitViewportPlacement
}

export interface UIKitDocumentViewSyncParams<K extends UIKitViewKind = UIKitViewKind> extends UIKitViewSyncBase<K> {
    space: "document"
    rect: UIKitRect
    anchor?: UIKitAnchor
}

export type UIKitViewSyncParams<K extends UIKitViewKind = UIKitViewKind> =
    | UIKitViewportViewSyncParams<K>
    | UIKitDocumentViewSyncParams<K>

export interface UIKitViewRemoveParams {
    id: string
    transition?: UIKitTransition
    to_style?: UIKitNodeStyle
}

export type UIKitViewBatchOp =
    | ({ op: "sync" } & { [K in UIKitViewKind]: UIKitViewSyncParams<K> }[UIKitViewKind])
    | ({ op: "remove" } & UIKitViewRemoveParams)

export type UIKitModalProps<K extends UIKitModalKind> = UIKitModalRegistry[K]["props"]
export type UIKitModalResult<K extends UIKitModalKind> = UIKitModalRegistry[K]["result"]

export interface UIKitModalOpenOptions<K extends UIKitModalKind> {
    anchor_rect?: UIKitRect
    props: UIKitModalProps<K>
}

export interface UIKitModalSession<K extends UIKitModalKind> {
    readonly id: string
    readonly kind: K
    readonly result: Promise<UIKitModalResult<K>>
    dismiss: () => Promise<void>
}

// ============================================================================
// Internal Event Bridge & Session Counter
// ============================================================================

type RawUIKitEventHandler = (event: { type: string; payload: Record<string, unknown> }) => void

const event_listeners_by_id = new Map<string, Set<RawUIKitEventHandler>>()
let unregister_root_listener: (() => void) | null = null
let modal_session_seq = 0

function ensure_event_bridge(): void {
    if (unregister_root_listener || typeof window === "undefined") return
    unregister_root_listener = handle_ios_ipc({
        type: UIKIT_EVENT_TYPE,
        handler: (raw) => {
            const id = typeof raw.id === "string" ? raw.id : ""
            const type = typeof raw.event === "string" ? raw.event : ""
            if (!id || !type) return
            const set = event_listeners_by_id.get(id)
            if (!set || set.size === 0) return
            const payload =
                typeof raw.payload === "object" && raw.payload !== null && !Array.isArray(raw.payload)
                    ? (raw.payload as Record<string, unknown>)
                    : {}
            for (const listener of Array.from(set)) {
                listener({ type, payload })
            }
        }
    })
}

function cleanup_event_bridge_if_idle(): void {
    if (event_listeners_by_id.size === 0 && unregister_root_listener) {
        unregister_root_listener()
        unregister_root_listener = null
    }
}

function supports_kind(kind: UIKitCapabilityKind): boolean {
    return has_ios_capability(UIKIT_CAPABILITY_PREFIX + kind)
}

// ============================================================================
// Public Structured Facade
// ============================================================================

/**
 * Strongly-typed client for the native iOS UIKit host, grouped by lifecycle:
 * - `ios_uikit.views`: persistent hosted controls (`viewport` overlays & `document` scrolling views)
 * - `ios_uikit.modals`: imperative presentations returning a `{ result, dismiss }` session handle
 * - `ios_uikit.actions`: fire-and-forget triggers (e.g. haptics)
 */
export const ios_uikit = {
    is_available(): boolean {
        return has_ios_capability("uikit")
    },

    has_liquid_glass(): boolean {
        return has_ios_capability("uikit_liquid_glass")
    },

    supports(kind: UIKitCapabilityKind): boolean {
        return supports_kind(kind)
    },

    measure_rect(element: Element, space: UIKitSpace = "viewport"): UIKitRect {
        const dom_rect = element.getBoundingClientRect()
        if (space === "document" && typeof window !== "undefined") {
            return {
                x: dom_rect.left + window.scrollX,
                y: dom_rect.top + window.scrollY,
                width: dom_rect.width,
                height: dom_rect.height
            }
        }
        return {
            x: dom_rect.left,
            y: dom_rect.top,
            width: dom_rect.width,
            height: dom_rect.height
        }
    },

    haptic(style: UIKitHapticStyle = "light"): boolean {
        if (!supports_kind("haptic")) return false
        ios_ipc_call<void>({
            type: UIKIT_TRIGGER_TYPE,
            payload: { kind: "haptic", props: { style } }
        }).catch(() => {})
        return true
    },

    views: {
        supports(kind: UIKitViewKind): boolean {
            return supports_kind(kind)
        },

        sync<K extends UIKitViewKind>(params: UIKitViewSyncParams<K>): Promise<void> {
            return ios_ipc_call<void>({
                type: UIKIT_SYNC_TYPE,
                payload: params as unknown as Record<string, unknown>
            })
        },

        batch(ops: UIKitViewBatchOp[]): Promise<void> {
            return ios_ipc_call<void>({
                type: UIKIT_BATCH_TYPE,
                payload: { ops }
            })
        },

        remove(params: UIKitViewRemoveParams): Promise<void> {
            return ios_ipc_call<void>({
                type: UIKIT_REMOVE_TYPE,
                payload: params as unknown as Record<string, unknown>
            })
        },

        on_event<K extends UIKitViewKind>(id: string, handler: (event: UIKitViewEvent<K>) => void): () => void {
            ensure_event_bridge()
            const raw_handler = handler as RawUIKitEventHandler
            let set = event_listeners_by_id.get(id)
            if (!set) {
                set = new Set()
                event_listeners_by_id.set(id, set)
            }
            set.add(raw_handler)
            return () => {
                const current = event_listeners_by_id.get(id)
                if (!current) return
                current.delete(raw_handler)
                if (current.size === 0) {
                    event_listeners_by_id.delete(id)
                }
                cleanup_event_bridge_if_idle()
            }
        }
    },

    modals: {
        supports(kind: UIKitModalKind): boolean {
            return supports_kind(kind)
        },

        open<K extends UIKitModalKind>(kind: K, options: UIKitModalOpenOptions<K>): UIKitModalSession<K> {
            modal_session_seq += 1
            const id = `${kind}:${modal_session_seq}`
            let is_settled = false

            const result = ios_ipc_call<UIKitModalResult<K>>({
                type: UIKIT_PRESENT_TYPE,
                payload: {
                    kind,
                    session_id: id,
                    anchor_rect: options.anchor_rect,
                    props: options.props
                }
            }).finally(() => {
                is_settled = true
            })

            return {
                id,
                kind,
                result,
                dismiss(): Promise<void> {
                    if (is_settled) return Promise.resolve()
                    is_settled = true
                    return ios_ipc_call<void>({
                        type: UIKIT_DISMISS_TYPE,
                        payload: { kind, session_id: id }
                    })
                }
            }
        },

        dismiss_all(kind?: UIKitModalKind): Promise<void> {
            return ios_ipc_call<void>({
                type: UIKIT_DISMISS_TYPE,
                payload: kind ? { kind } : {}
            })
        }
    },

    actions: {
        supports(kind: UIKitActionKind): boolean {
            return supports_kind(kind)
        },

        trigger<K extends UIKitActionKind>(kind: K, props: UIKitActionRegistry[K]["props"]): Promise<void> {
            return ios_ipc_call<void>({
                type: UIKIT_TRIGGER_TYPE,
                payload: { kind, props }
            })
        }
    }
} as const

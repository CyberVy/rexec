import type { ComponentPropsWithRef, ReactNode, Ref } from "react"
import type { UIKitSymbolSpec } from "@/infra"

// ============================================================================
// Public View & Component Types
// ============================================================================

export type ToolbarColor = string | { light: string; dark: string }

export interface ResolvedToolbarColor {
    light: string
    dark: string
}

export type ToolbarLayout = "bottom-floating" | "top-floating"

export interface View<T extends string = string> {
    /** Unique identifier for the view */
    id: T
    /** Label text displayed in web and native toolbars */
    label?: string
    /** React node for the icon displayed in the web navigation bar */
    icon?: ReactNode
    /** SF Symbol name or configuration for the iOS native toolbar */
    native_icon?: UIKitSymbolSpec
    /** Default active icon and label color for this view (overrides toolbar active_color) */
    active_color?: ToolbarColor
    /** Component or content to render when this view is selected */
    content: ReactNode
    /** Override global keep-alive setting for this specific view */
    keep_alive?: boolean
    /** Override global scroll memory setting for this specific view. Only effective when keep_alive resolves to true. */
    remember_scroll?: boolean
    /** Whether horizontal swipe transition is enabled for this view. Defaults to true. */
    swipe_enabled?: boolean
    /** Hide the floating toolbar while this view is active */
    hide_toolbar?: boolean
    /** Whether overscroll (rubber-band) behavior is enabled on the root element for this view. Defaults to true. */
    overscroll_enabled?: boolean
}

export type ViewSwitcherProps<T extends string = string> = Omit<
    ComponentPropsWithRef<"div">,
    "children" | "onChange"
> & {
    /** Unique identifier for registering with the view switcher controller */
    id?: string
    /** List of view configurations */
    views: View<T>[]
    /** The active view ID for controlled mode */
    active_view_id?: T
    /** Initial active view ID for uncontrolled mode */
    default_active_view_id?: T
    /** Fired when a view transition animation begins (Step 5), or right before an instant switch. */
    on_view_change_start?: (view_id: T) => void
    /** Fired when a view switch has settled (Step 6, after returning to static and restoring scroll), or immediately on an instant switch. */
    on_view_change?: (view_id: T) => void
    /** Default keep-alive value if a view doesn't specify keep_alive */
    keep_alive_default?: boolean
    /** Whether to automatically remember and restore scroll positions of keep-alive views */
    remember_scroll?: boolean
    /** Layout positioning: bottom floating (default) or top floating */
    toolbar_layout?: ToolbarLayout
    /** Suppress floating toolbars for this switcher and nested switchers (e.g. during launch splash) */
    toolbar_hidden?: boolean
    /** Default active icon and label color for the toolbar */
    active_color?: ToolbarColor
}

// ============================================================================
// Internal Controller & Presentation Types
// ============================================================================

export interface ViewSwitcherInstance {
    id: string
    parent_id: string | null
    parent_view_id: string | null
    active_view_id: string
    preview_view_id: string | null
    is_transitioning: boolean
}

export interface ViewSwitcherControllerState {
    instances: Record<string, ViewSwitcherInstance>
    active_transition_switcher_id: string | null
    is_toolbar_hidden: boolean
    active_color_overrides: Record<string, ResolvedToolbarColor>
    view_active_color_overrides: Record<string, ResolvedToolbarColor>
}

export interface SwitchViewEventDetail {
    switcher_id: string
    view_id: string
}

export interface ViewSwitcherToolbarProps<T extends string> {
    views: View<T>[]
    active_view_id: T
    toolbar_layout: ToolbarLayout
    visible: boolean
    interactive: boolean
    active_color: ResolvedToolbarColor | null
    on_view_select: (view_id: T) => void
    anchor_only?: boolean
    ref?: Ref<HTMLDivElement>
}

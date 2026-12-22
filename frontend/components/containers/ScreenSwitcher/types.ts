import type { ComponentPropsWithRef, ReactNode } from "react"
import type { UIKitSymbolSpec } from "@/infra"

// ============================================================================
// Public Screen & Component Types
// ============================================================================

export type ToolbarColor = string | { light: string; dark: string }

export interface ResolvedToolbarColor {
    light: string
    dark: string
}

export type ToolbarLayout = "bottom-floating" | "top-floating"

export interface ScreenSwitcherItem<T extends string = string> {
    /** Unique identifier for the screen */
    id: T
    /** Label text displayed in web and native toolbars */
    label?: string
    /** React node for the icon displayed in the web navigation bar */
    icon?: ReactNode
    /** SF Symbol name or configuration for the iOS native toolbar */
    native_icon?: UIKitSymbolSpec
    /** Default active icon and label color for this screen (overrides toolbar active_color) */
    active_color?: ToolbarColor
    /** Component or content to render when this screen is selected */
    content: ReactNode
    /** Override global keep-alive setting for this specific screen */
    keep_alive?: boolean
    /** Override global scroll memory setting for this specific screen. Only effective when keep_alive resolves to true. */
    remember_scroll?: boolean
    /** Whether horizontal swipe transition is enabled for this screen. Defaults to true. */
    swipe_enabled?: boolean
    /** Hide the floating toolbar while this screen is active */
    hide_toolbar?: boolean
    /** Whether overscroll (rubber-band) behavior is enabled on the root element for this screen. Defaults to true. */
    overscroll_enabled?: boolean
}

export type ScreenSwitcherProps<T extends string = string> = Omit<
    ComponentPropsWithRef<"div">,
    "children" | "onChange"
> & {
    /** Unique identifier for registering with the screen switcher controller */
    id?: string
    /** List of screen configurations */
    screens: ScreenSwitcherItem<T>[]
    /** The active screen ID for controlled mode */
    active_screen_id?: T
    /** Initial active screen ID for uncontrolled mode */
    default_active_screen_id?: T
    /** Fired when a screen transition animation begins (Step 5), or right before an instant switch. */
    on_screen_change_start?: (screen_id: T) => void
    /** Fired when a screen switch has settled (Step 6, after returning to static and restoring scroll), or immediately on an instant switch. */
    on_screen_change?: (screen_id: T) => void
    /** Default keep-alive value if a screen doesn't specify keep_alive */
    keep_alive_default?: boolean
    /** Whether to automatically remember and restore scroll positions of keep-alive screens */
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

export interface ScreenSwitcherInstance {
    id: string
    parent_id: string | null
    parent_screen_id: string | null
    active_screen_id: string
    preview_screen_id: string | null
    is_transitioning: boolean
    last_change_animated: boolean
}

export interface ScreenSwitcherControllerState {
    instances: Record<string, ScreenSwitcherInstance>
    active_transition_switcher_id: string | null
    is_toolbar_hidden: boolean
    active_color_overrides: Record<string, ResolvedToolbarColor>
    screen_active_color_overrides: Record<string, ResolvedToolbarColor>
}

export interface SwitchScreenEventDetail {
    switcher_id: string
    screen_id: string
}

export interface ScreenSwitcherToolbarProps<T extends string> {
    screens: ScreenSwitcherItem<T>[]
    active_screen_id: T
    toolbar_layout: ToolbarLayout
    visible: boolean
    interactive: boolean
    active_color: ResolvedToolbarColor | null
    on_screen_select: (screen_id: T) => boolean
}

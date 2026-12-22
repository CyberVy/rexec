import { BaseController } from "@/infra"
import type {
    ResolvedToolbarColor,
    ScreenSwitcherControllerState,
    ScreenSwitcherInstance,
    SwitchScreenEventDetail,
    ToolbarColor
} from "./types"

const GLOBAL_COLOR_SCOPE = "*"
const OVERSCROLL_TOLERANCE_PX = 2

function is_in_overscroll(): boolean {
    if (typeof window === "undefined" || typeof document === "undefined") return false
    const scroll_y = window.scrollY
    const max_scroll_y = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    return scroll_y < -OVERSCROLL_TOLERANCE_PX || scroll_y > max_scroll_y + OVERSCROLL_TOLERANCE_PX
}

export const INITIAL_SCREEN_SWITCHER_STATE: ScreenSwitcherControllerState = {
    instances: {},
    active_transition_switcher_id: null,
    is_toolbar_hidden: false,
    active_color_overrides: {},
    screen_active_color_overrides: {}
}

export function normalize_toolbar_color(color: ToolbarColor | null | undefined): ResolvedToolbarColor | null {
    if (!color) return null
    if (typeof color === "string") {
        const trimmed = color.trim()
        return trimmed ? { light: trimmed, dark: trimmed } : null
    }
    const light = color.light.trim()
    const dark = color.dark.trim()
    if (!light && !dark) return null
    return { light: light || dark, dark: dark || light }
}

function screen_color_key(screen_id: string, switcher_id?: string): string {
    return `${switcher_id ?? GLOBAL_COLOR_SCOPE}:${screen_id}`
}

function are_colors_equal(a: ResolvedToolbarColor | undefined, b: ResolvedToolbarColor | null): boolean {
    if (!a && !b) return true
    if (!a || !b) return false
    return a.light === b.light && a.dark === b.dark
}

export function resolve_toolbar_color_override(
    state: Readonly<ScreenSwitcherControllerState>,
    switcher_id: string,
    screen_id: string
): ResolvedToolbarColor | null {
    return (
        state.screen_active_color_overrides[screen_color_key(screen_id, switcher_id)] ??
        state.screen_active_color_overrides[screen_color_key(screen_id)] ??
        state.active_color_overrides[switcher_id] ??
        state.active_color_overrides[GLOBAL_COLOR_SCOPE] ??
        null
    )
}

export function resolve_host_status(
    state: Readonly<ScreenSwitcherControllerState>,
    parent_id: string | null,
    parent_screen_id: string | null
): { is_host_visible: boolean; is_host_transitioning: boolean; is_host_animated: boolean } {
    let curr_parent_id = parent_id
    let curr_parent_screen_id = parent_screen_id
    let is_host_visible = true
    let is_host_transitioning = false
    let is_host_animated = false
    const visited = new Set<string>()

    while (curr_parent_id !== null) {
        if (visited.has(curr_parent_id)) break
        visited.add(curr_parent_id)

        const parent = state.instances[curr_parent_id]
        if (!parent) {
            is_host_visible = false
            break
        }
        if (parent.is_transitioning) {
            is_host_transitioning = true
            is_host_visible = false
            is_host_animated = true
        }
        if (parent.last_change_animated) {
            is_host_animated = true
        }
        if (parent.active_screen_id !== curr_parent_screen_id) {
            is_host_visible = false
        }
        curr_parent_screen_id = parent.parent_screen_id
        curr_parent_id = parent.parent_id
    }

    return { is_host_visible, is_host_transitioning, is_host_animated }
}

class ScreenSwitcherController extends BaseController<ScreenSwitcherControllerState, "change" | "switch_screen"> {
    protected override _state: ScreenSwitcherControllerState = INITIAL_SCREEN_SWITCHER_STATE

    private registration_tokens = new Map<string, symbol>()
    /** Synchronous mutual-exclusion lock so two nested switchers can never transition at once. */
    private transition_lock_id: string | null = null

    // ============================================================================
    // Public Imperative API
    // ============================================================================

    public switch_screen(screen_id: string, switcher_id?: string): boolean {
        const id = switcher_id ?? this.get_root_switcher_id()
        if (!id || !(id in this._state.instances)) return false

        this.dispatchEvent(
            new CustomEvent<SwitchScreenEventDetail>("switch_screen", {
                detail: { switcher_id: id, screen_id }
            })
        )
        return true
    }

    public hide_toolbar(): void {
        if (this._state.is_toolbar_hidden) return
        this.update_state({ is_toolbar_hidden: true })
    }

    public show_toolbar(): void {
        if (!this._state.is_toolbar_hidden) return
        this.update_state({ is_toolbar_hidden: false })
    }

    public set_active_color(color: ToolbarColor | null, switcher_id?: string): void {
        const key = switcher_id ?? GLOBAL_COLOR_SCOPE
        const resolved = normalize_toolbar_color(color)
        if (are_colors_equal(this._state.active_color_overrides[key], resolved)) return

        const next_overrides = { ...this._state.active_color_overrides }
        if (resolved) {
            next_overrides[key] = resolved
        } else {
            delete next_overrides[key]
        }
        this.update_state({ active_color_overrides: next_overrides })
    }

    public set_screen_active_color(screen_id: string, color: ToolbarColor | null, switcher_id?: string): void {
        const key = screen_color_key(screen_id, switcher_id)
        const resolved = normalize_toolbar_color(color)
        if (are_colors_equal(this._state.screen_active_color_overrides[key], resolved)) return

        const next_overrides = { ...this._state.screen_active_color_overrides }
        if (resolved) {
            next_overrides[key] = resolved
        } else {
            delete next_overrides[key]
        }
        this.update_state({ screen_active_color_overrides: next_overrides })
    }

    // ============================================================================
    // Transition Mutual-Exclusion Lock & Lifecycle Sync
    // ============================================================================

    public is_transition_locked(exclude_id?: string): boolean {
        return this.transition_lock_id !== null && this.transition_lock_id !== exclude_id
    }

    public can_switch(block_on_overscroll = true): boolean {
        if (this.is_transition_locked()) return false
        if (block_on_overscroll && is_in_overscroll()) return false
        return true
    }

    public claim_transition(id: string): boolean {
        if (this.transition_lock_id !== null) return false
        this.transition_lock_id = id
        return true
    }

    public notify_transition_started(id: string): void {
        if (this.transition_lock_id !== id) return
        const current = this._state.instances[id]
        if (!current) return

        this.update_state({
            active_transition_switcher_id: id,
            instances: {
                ...this._state.instances,
                [id]: {
                    ...current,
                    is_transitioning: true,
                    preview_screen_id: null,
                    last_change_animated: true
                }
            }
        })
    }

    public notify_transition_preview(id: string, preview_screen_id: string): void {
        if (this.transition_lock_id !== id) return
        const current = this._state.instances[id]
        if (!current || current.preview_screen_id === preview_screen_id) return

        this.update_state({
            active_transition_switcher_id: id,
            instances: {
                ...this._state.instances,
                [id]: {
                    ...current,
                    is_transitioning: true,
                    preview_screen_id
                }
            }
        })
    }

    public release_transition(id: string, settled_active_screen_id?: string): void {
        if (this.transition_lock_id === id) {
            this.transition_lock_id = null
        }

        const current = this._state.instances[id]
        if (!current) {
            if (this._state.active_transition_switcher_id === id) {
                this.update_state({ active_transition_switcher_id: this.transition_lock_id })
            }
            return
        }

        const next_active_screen_id = settled_active_screen_id ?? current.active_screen_id
        if (
            !current.is_transitioning &&
            current.preview_screen_id === null &&
            current.active_screen_id === next_active_screen_id &&
            this._state.active_transition_switcher_id === this.transition_lock_id
        ) {
            return
        }

        this.update_state({
            active_transition_switcher_id: this.transition_lock_id,
            instances: {
                ...this._state.instances,
                [id]: {
                    ...current,
                    active_screen_id: next_active_screen_id,
                    preview_screen_id: null,
                    is_transitioning: false,
                    last_change_animated: true
                }
            }
        })
    }

    // ============================================================================
    // Internal Registry Coordination
    // ============================================================================

    public register(instance: ScreenSwitcherInstance): () => void {
        const token = Symbol(instance.id)
        this.registration_tokens.set(instance.id, token)

        this.update_state({
            instances: {
                ...this._state.instances,
                [instance.id]: instance
            }
        })

        return () => {
            if (this.registration_tokens.get(instance.id) !== token) return
            this.registration_tokens.delete(instance.id)

            if (this.transition_lock_id === instance.id) {
                this.transition_lock_id = null
            }

            const next_instances = { ...this._state.instances }
            delete next_instances[instance.id]
            this.update_state({
                active_transition_switcher_id:
                    this._state.active_transition_switcher_id === instance.id
                        ? this.transition_lock_id
                        : this._state.active_transition_switcher_id,
                instances: next_instances
            })
        }
    }

    public update_instance(
        id: string,
        updates: Partial<Pick<ScreenSwitcherInstance, "parent_id" | "parent_screen_id" | "active_screen_id">>
    ): void {
        const current = this._state.instances[id]
        if (!current) return

        const next_parent_id = updates.parent_id !== undefined ? updates.parent_id : current.parent_id
        const next_parent_screen_id =
            updates.parent_screen_id !== undefined ? updates.parent_screen_id : current.parent_screen_id
        const next_active_screen_id =
            updates.active_screen_id !== undefined ? updates.active_screen_id : current.active_screen_id

        if (
            next_parent_id === current.parent_id &&
            next_parent_screen_id === current.parent_screen_id &&
            next_active_screen_id === current.active_screen_id
        ) {
            return
        }

        const did_active_screen_change = next_active_screen_id !== current.active_screen_id

        this.update_state({
            instances: {
                ...this._state.instances,
                [id]: {
                    ...current,
                    parent_id: next_parent_id,
                    parent_screen_id: next_parent_screen_id,
                    active_screen_id: next_active_screen_id,
                    last_change_animated: did_active_screen_change ? false : current.last_change_animated
                }
            }
        })
    }

    public is_instance_host_visible(id: string): boolean {
        const current = this._state.instances[id]
        if (!current) return true
        return resolve_host_status(this._state, current.parent_id, current.parent_screen_id).is_host_visible
    }

    private get_root_switcher_id(): string | undefined {
        for (const instance of Object.values(this._state.instances)) {
            if (instance.parent_id === null) {
                return instance.id
            }
        }
        return Object.keys(this._state.instances)[0]
    }
}

export const screen_switcher_controller = new ScreenSwitcherController()

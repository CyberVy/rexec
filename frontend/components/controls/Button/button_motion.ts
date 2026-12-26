import { SPRING_SAMPLE_DT_MS, evaluate_spring_track, is_spring_settled, sample_spring, step_spring } from "@/infra"
import type { SampledSpringTrack, SpringPhysics, SpringState } from "@/infra"

export type ButtonMotion = "press" | "rubber" | "glass" | "none"

const MIN_PRESS_DWELL_MS = 85
const SPRING_MAX_DURATION_MS = 1200
const SPRING_MAX_FRAME_DT_S = 0.032
const MAX_HANDOFF_OFFSET_VEL_PX_S = 600
const MAX_HANDOFF_SCALE_VEL = 4

const DRAG_ENGAGE_THRESHOLD_PX = 3
const RUBBER_MAX_PULL_PX = 6.5
const GLASS_MAX_PULL_PX = 8.5
const RUBBER_MAX_STRETCH = 0.032
const GLASS_MAX_STRETCH = 0.048
const RUBBER_HOVER_PULL_PX = 2.4
const GLASS_HOVER_PULL_PX = 3.2
const GLASS_HOVER_GLOW_OPACITY = 0.28

const PRESS_SCALE_PX = 3.2
const PRESS_SCALE_MIN = 0.025
const PRESS_SCALE_MAX = 0.065

const GLASS_LIFT_PX = 4.4
const GLASS_LIFT_MIN = 0.03
const GLASS_LIFT_MAX = 0.082

const HOVER_SCALE_PX_PRESS = 2.2
const HOVER_SCALE_MAX_PRESS = 0.018
const HOVER_SCALE_PX_RUBBER = 3.2
const HOVER_SCALE_MAX_RUBBER = 0.028
const HOVER_SCALE_PX_GLASS = 3.8
const HOVER_SCALE_MAX_GLASS = 0.034

const PRESS_RETAP_VELOCITY = -0.75
const GLASS_RETAP_VELOCITY = -1.15

const PRESS_DOWN_PHYSICS: SpringPhysics = {
    stiffness: 520,
    damping: 32,
    pos_epsilon: 0.0008,
    vel_epsilon: 0.01
}

const PRESS_RELEASE_PHYSICS: SpringPhysics = {
    stiffness: 320,
    damping: 22,
    pos_epsilon: 0.0008,
    vel_epsilon: 0.01
}

const GLASS_LIFT_PHYSICS: SpringPhysics = {
    stiffness: 340,
    damping: 25,
    pos_epsilon: 0.0008,
    vel_epsilon: 0.01
}

const GLASS_RELEASE_PHYSICS: SpringPhysics = {
    stiffness: 260,
    damping: 21,
    pos_epsilon: 0.0008,
    vel_epsilon: 0.01
}

const HOVER_SCALE_PHYSICS: SpringPhysics = {
    stiffness: 380,
    damping: 30,
    pos_epsilon: 0.0008,
    vel_epsilon: 0.01
}

const OFFSET_SNAP_PHYSICS: SpringPhysics = {
    stiffness: 340,
    damping: 22,
    pos_epsilon: 0.12,
    vel_epsilon: 1.5
}

const OFFSET_FOLLOW_PHYSICS: SpringPhysics = {
    stiffness: 880,
    damping: 54,
    pos_epsilon: 0.12,
    vel_epsilon: 1.5
}

const HOVER_OFFSET_FOLLOW_PHYSICS: SpringPhysics = {
    stiffness: 320,
    damping: 28,
    pos_epsilon: 0.1,
    vel_epsilon: 1
}

const GLOW_UP_PHYSICS: SpringPhysics = {
    stiffness: 320,
    damping: 28,
    pos_epsilon: 0.004,
    vel_epsilon: 0.02,
    min: 0,
    max: 1
}

const GLOW_DOWN_PHYSICS: SpringPhysics = {
    stiffness: 220,
    damping: 26,
    pos_epsilon: 0.004,
    vel_epsilon: 0.02,
    min: 0,
    max: 1
}

const REDUCED_MOTION_QUERY =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null

const FINE_HOVER_QUERY =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(hover: hover) and (pointer: fine)")
        : null

function prefers_reduced_motion(): boolean {
    return REDUCED_MOTION_QUERY?.matches ?? false
}

function supports_fine_hover(): boolean {
    return FINE_HOVER_QUERY?.matches ?? false
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value))
}

function supports_drag(mode: ButtonMotion): boolean {
    return mode === "rubber" || mode === "glass"
}

function get_max_pull_px(mode: ButtonMotion): number {
    return mode === "glass" ? GLASS_MAX_PULL_PX : RUBBER_MAX_PULL_PX
}

function get_max_stretch(mode: ButtonMotion): number {
    return mode === "glass" ? GLASS_MAX_STRETCH : RUBBER_MAX_STRETCH
}

function get_hover_pull_px(mode: ButtonMotion): number {
    return mode === "glass" ? GLASS_HOVER_PULL_PX : RUBBER_HOVER_PULL_PX
}

function compute_press_scale_delta(mode: ButtonMotion, max_dim: number): number {
    const safe_dim = Math.max(24, max_dim)
    if (mode === "glass") {
        return clamp(GLASS_LIFT_PX / safe_dim, GLASS_LIFT_MIN, GLASS_LIFT_MAX)
    }
    return -clamp(PRESS_SCALE_PX / safe_dim, PRESS_SCALE_MIN, PRESS_SCALE_MAX)
}

function compute_hover_scale_delta(mode: ButtonMotion, max_dim: number): number {
    const safe_dim = Math.max(24, max_dim)
    if (mode === "glass") {
        return clamp(HOVER_SCALE_PX_GLASS / safe_dim, 0.008, HOVER_SCALE_MAX_GLASS)
    }
    if (mode === "rubber") {
        return clamp(HOVER_SCALE_PX_RUBBER / safe_dim, 0.008, HOVER_SCALE_MAX_RUBBER)
    }
    return clamp(HOVER_SCALE_PX_PRESS / safe_dim, 0.006, HOVER_SCALE_MAX_PRESS)
}

function compute_rubber_pull(dx: number, dy: number, max_pull: number): { x: number; y: number } {
    const dist = Math.hypot(dx, dy)
    if (dist <= 0.001) return { x: 0, y: 0 }
    const resisted = max_pull * Math.tanh(dist / (max_pull * 3.2))
    const ratio = resisted / dist
    return { x: dx * ratio, y: dy * ratio }
}

function format_button_transform(
    x: number,
    y: number,
    scale_offset: number,
    mode: ButtonMotion,
    stretch_enabled: boolean
): string {
    let sx = 1 + scale_offset
    let sy = 1 + scale_offset

    if (stretch_enabled && supports_drag(mode)) {
        const max_pull = get_max_pull_px(mode)
        const max_stretch = get_max_stretch(mode)
        const stretch_x = Math.min(1, Math.abs(x) / max_pull) * max_stretch
        const stretch_y = Math.min(1, Math.abs(y) / max_pull) * max_stretch
        sx *= 1 + stretch_x - stretch_y * 0.45
        sy *= 1 + stretch_y - stretch_x * 0.45
    }

    const has_translate = Math.abs(x) > 0.02 || Math.abs(y) > 0.02
    const has_scale = Math.abs(sx - 1) > 0.0004 || Math.abs(sy - 1) > 0.0004

    if (!has_translate && !has_scale) {
        return "translate3d(0px, 0px, 0) scale(1, 1)"
    }
    if (!has_translate) {
        return `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
    }
    if (!has_scale) {
        return `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`
    }
    return `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
}

interface ActiveTrackSet {
    anim: Animation
    glow_anim: Animation | null
    start_time_ms: number
    duration_ms: number
    track_x: SampledSpringTrack | null
    track_y: SampledSpringTrack | null
    track_scale: SampledSpringTrack | null
    track_glow: SampledSpringTrack | null
    base_x: number
    base_y: number
    base_scale: number
    base_glow: number
    keep_final: boolean
}

interface PressSession {
    pointer_id: number
    pointer_type: string
    start_x: number
    start_y: number
    started_at: number
    has_dragged: boolean
    cleanup_window: () => void
}

/**
 * Hybrid compositor WAAPI + interactive rAF spring motion engine for `Button`.
 *
 * - Idle state allocates no timers, no rAF loops, and no `window` listeners.
 * - Autonomous press, release, hover, and highlight transitions pre-sample 120Hz spring
 *   tracks into Web Animations API keyframes on the compositor thread.
 * - Pure-visual drag and magnetic hover track pointer movement via rAF and hand off
 *   position + velocity seamlessly to WAAPI on release or leave.
 * - Never calls `setPointerCapture` or `preventDefault`, preserving native scroll and
 *   iOS `HapticContainer` synthesized click haptics.
 */
export class ButtonMotionEngine {
    private mode: ButtonMotion
    private button_el: HTMLButtonElement | null = null
    private highlight_el: HTMLSpanElement | null = null

    private x = 0
    private vx = 0
    private y = 0
    private vy = 0
    private scale_offset = 0
    private v_scale = 0
    private glow = 0
    private v_glow = 0

    private target_x = 0
    private target_y = 0
    private target_scale = 0
    private target_glow = 0

    private measured_max_dim = 48
    private is_hovered = false
    private is_keyboard_pressed = false
    private press_session: PressSession | null = null
    private release_dwell_timer: number | null = null

    private active_tracks: ActiveTrackSet | null = null
    private raf_id: number | null = null
    private raf_last_time: number | null = null

    constructor(mode: ButtonMotion) {
        this.mode = mode
    }

    public set_elements(button: HTMLButtonElement | null, highlight: HTMLSpanElement | null): void {
        this.button_el = button
        this.highlight_el = highlight
        if (!button) {
            this.reset()
        }
    }

    public set_mode(next_mode: ButtonMotion): void {
        if (this.mode === next_mode) return
        this.mode = next_mode
        this.reset()
    }

    public handle_pointer_enter(pointer_type: string): void {
        if (this.mode === "none" || pointer_type !== "mouse" || !supports_fine_hover()) return
        this.is_hovered = true
        if (this.press_session || this.is_keyboard_pressed) return

        this.measure_button()
        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }

        this.target_x = 0
        this.target_y = 0
        this.target_scale = compute_hover_scale_delta(this.mode, this.measured_max_dim)
        this.target_glow = this.mode === "glass" ? GLASS_HOVER_GLOW_OPACITY : 0
        this.play_compositor_transition(HOVER_SCALE_PHYSICS, OFFSET_SNAP_PHYSICS, GLOW_UP_PHYSICS, false)
    }

    public handle_pointer_move_hover(client_x: number, client_y: number, pointer_type: string): void {
        if (
            this.mode === "none" ||
            !supports_drag(this.mode) ||
            pointer_type !== "mouse" ||
            !supports_fine_hover() ||
            !this.is_hovered ||
            this.press_session ||
            this.is_keyboard_pressed ||
            prefers_reduced_motion()
        ) {
            return
        }

        const el = this.button_el
        if (!el) return
        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return

        const base_center_x = rect.left + rect.width / 2 - this.x
        const base_center_y = rect.top + rect.height / 2 - this.y
        const nx = clamp((client_x - base_center_x) / (rect.width / 2), -1, 1)
        const ny = clamp((client_y - base_center_y) / (rect.height / 2), -1, 1)
        const max_hover = get_hover_pull_px(this.mode)

        this.target_x = nx * max_hover
        this.target_y = ny * max_hover
        this.target_scale = compute_hover_scale_delta(this.mode, this.measured_max_dim)
        this.target_glow = this.mode === "glass" ? GLASS_HOVER_GLOW_OPACITY : 0
        this.enter_interactive_raf()
    }

    public handle_pointer_leave(pointer_type: string): void {
        if (pointer_type !== "mouse") return
        this.is_hovered = false
        if (this.press_session || this.is_keyboard_pressed) return

        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }

        this.transition_to_rest()
    }

    public handle_pointer_down(
        pointer_id: number,
        pointer_type: string,
        button: number,
        client_x: number,
        client_y: number,
        timestamp: number
    ): void {
        if (this.mode === "none") return
        if (pointer_type === "mouse" && button !== 0) return
        if (this.press_session) return

        this.clear_release_dwell_timer()
        this.measure_button()

        const track_drag = supports_drag(this.mode) && !prefers_reduced_motion()

        const on_window_pointer_move = (event: PointerEvent) => {
            if (!this.press_session || event.pointerId !== this.press_session.pointer_id) return
            this.handle_drag_move(event.clientX, event.clientY)
        }
        const on_window_pointer_up = (event: PointerEvent) => {
            if (!this.press_session || event.pointerId !== this.press_session.pointer_id) return
            this.finish_press(true, event.timeStamp, event.clientX, event.clientY)
        }
        const on_window_pointer_cancel = (event: PointerEvent) => {
            if (!this.press_session || event.pointerId !== this.press_session.pointer_id) return
            this.finish_press(false, event.timeStamp)
        }

        if (track_drag) {
            window.addEventListener("pointermove", on_window_pointer_move, { passive: true })
        }
        window.addEventListener("pointerup", on_window_pointer_up, { passive: true })
        window.addEventListener("pointercancel", on_window_pointer_cancel, { passive: true })

        this.press_session = {
            pointer_id,
            pointer_type,
            start_x: client_x,
            start_y: client_y,
            started_at: timestamp,
            has_dragged: false,
            cleanup_window: () => {
                if (track_drag) {
                    window.removeEventListener("pointermove", on_window_pointer_move)
                }
                window.removeEventListener("pointerup", on_window_pointer_up)
                window.removeEventListener("pointercancel", on_window_pointer_cancel)
            }
        }

        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }

        this.sync_state_from_active()

        const next_scale = compute_press_scale_delta(this.mode, this.measured_max_dim)
        // Inject a tactile impulse when re-tapping before the previous press settles.
        if (this.mode === "glass" && this.scale_offset > next_scale * 0.25) {
            this.v_scale = Math.min(this.v_scale, GLASS_RETAP_VELOCITY)
        } else if (this.mode !== "glass" && this.scale_offset < next_scale * 0.25) {
            this.v_scale = Math.min(this.v_scale, PRESS_RETAP_VELOCITY)
        }

        this.target_x = 0
        this.target_y = 0
        this.target_scale = next_scale
        this.target_glow = this.mode === "glass" ? 1 : 0

        const scale_physics = this.mode === "glass" ? GLASS_LIFT_PHYSICS : PRESS_DOWN_PHYSICS
        this.play_compositor_transition(scale_physics, OFFSET_SNAP_PHYSICS, GLOW_UP_PHYSICS, false)
    }

    public handle_key_down(key: string, repeat: boolean): void {
        if (this.mode === "none" || repeat || (key !== "Enter" && key !== " ")) return
        if (this.is_keyboard_pressed || this.press_session) return

        this.clear_release_dwell_timer()
        this.is_keyboard_pressed = true
        this.measure_button()

        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }

        this.sync_state_from_active()
        this.target_x = 0
        this.target_y = 0
        this.target_scale = compute_press_scale_delta(this.mode, this.measured_max_dim)
        this.target_glow = this.mode === "glass" ? 1 : 0

        const scale_physics = this.mode === "glass" ? GLASS_LIFT_PHYSICS : PRESS_DOWN_PHYSICS
        this.play_compositor_transition(scale_physics, OFFSET_SNAP_PHYSICS, GLOW_UP_PHYSICS, false)
    }

    public handle_key_up(key: string): void {
        if (!this.is_keyboard_pressed || (key !== "Enter" && key !== " ")) return
        this.is_keyboard_pressed = false

        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }
        this.release_to_idle_or_hover()
    }

    public handle_blur(): void {
        if (!this.is_keyboard_pressed) return
        this.is_keyboard_pressed = false
        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }
        this.release_to_idle_or_hover()
    }

    public reset(): void {
        this.clear_release_dwell_timer()
        this.cleanup_press_session()
        this.is_hovered = false
        this.is_keyboard_pressed = false
        this.stop_raf()
        this.cancel_active_tracks()
        this.x = 0
        this.vx = 0
        this.y = 0
        this.vy = 0
        this.scale_offset = 0
        this.v_scale = 0
        this.glow = 0
        this.v_glow = 0
        this.target_x = 0
        this.target_y = 0
        this.target_scale = 0
        this.target_glow = 0
        this.clear_inline_styles()
    }

    public dispose(): void {
        this.reset()
        this.button_el = null
        this.highlight_el = null
    }

    // ============================================================================
    // Interactive Drag & Release Flow
    // ============================================================================

    private handle_drag_move(client_x: number, client_y: number): void {
        const session = this.press_session
        if (!session) return

        const dx = client_x - session.start_x
        const dy = client_y - session.start_y

        if (!session.has_dragged) {
            if (Math.hypot(dx, dy) < DRAG_ENGAGE_THRESHOLD_PX) return
            session.has_dragged = true
        }

        const pull = compute_rubber_pull(dx, dy, get_max_pull_px(this.mode))
        this.target_x = pull.x
        this.target_y = pull.y
        this.enter_interactive_raf()
    }

    private finish_press(completed: boolean, timestamp: number, release_x?: number, release_y?: number): void {
        const session = this.press_session
        if (!session) return

        this.press_session = null
        session.cleanup_window()

        if (
            session.pointer_type === "mouse" &&
            supports_fine_hover() &&
            release_x !== undefined &&
            release_y !== undefined
        ) {
            const rect = this.button_el?.getBoundingClientRect()
            this.is_hovered = Boolean(
                rect &&
                release_x >= rect.left &&
                release_x <= rect.right &&
                release_y >= rect.top &&
                release_y <= rect.bottom
            )
        } else if (session.pointer_type !== "mouse") {
            this.is_hovered = false
        }

        if (prefers_reduced_motion()) {
            this.apply_reduced_motion_state()
            return
        }

        if (!completed || session.has_dragged) {
            this.release_to_idle_or_hover(session.has_dragged)
            return
        }

        const elapsed = Math.max(0, timestamp - session.started_at)
        const remaining = MIN_PRESS_DWELL_MS - elapsed
        if (remaining <= 0) {
            this.release_to_idle_or_hover(false)
            return
        }

        this.release_dwell_timer = window.setTimeout(() => {
            this.release_dwell_timer = null
            if (this.press_session || this.is_keyboard_pressed) return
            this.release_to_idle_or_hover(false)
        }, remaining)
    }

    private release_to_idle_or_hover(from_drag = false): void {
        if (this.is_hovered && supports_fine_hover()) {
            this.target_x = 0
            this.target_y = 0
            this.target_scale = compute_hover_scale_delta(this.mode, this.measured_max_dim)
            this.target_glow = this.mode === "glass" ? GLASS_HOVER_GLOW_OPACITY : 0
            const scale_physics = this.mode === "glass" ? GLASS_RELEASE_PHYSICS : PRESS_RELEASE_PHYSICS
            this.play_compositor_transition(scale_physics, OFFSET_SNAP_PHYSICS, GLOW_DOWN_PHYSICS, from_drag)
            return
        }

        this.transition_to_rest(from_drag)
    }

    private transition_to_rest(from_drag = false): void {
        this.target_x = 0
        this.target_y = 0
        this.target_scale = 0
        this.target_glow = 0
        const scale_physics = this.mode === "glass" ? GLASS_RELEASE_PHYSICS : PRESS_RELEASE_PHYSICS
        this.play_compositor_transition(scale_physics, OFFSET_SNAP_PHYSICS, GLOW_DOWN_PHYSICS, from_drag)
    }

    // ============================================================================
    // Compositor WAAPI Playback
    // ============================================================================

    private play_compositor_transition(
        scale_physics: SpringPhysics,
        offset_physics: SpringPhysics,
        glow_physics: SpringPhysics,
        stretch_enabled: boolean
    ): void {
        this.sync_state_from_active()
        this.stop_raf()
        this.cancel_active_tracks()

        this.vx = clamp(this.vx, -MAX_HANDOFF_OFFSET_VEL_PX_S, MAX_HANDOFF_OFFSET_VEL_PX_S)
        this.vy = clamp(this.vy, -MAX_HANDOFF_OFFSET_VEL_PX_S, MAX_HANDOFF_OFFSET_VEL_PX_S)
        this.v_scale = clamp(this.v_scale, -MAX_HANDOFF_SCALE_VEL, MAX_HANDOFF_SCALE_VEL)

        const is_rest_target =
            this.target_x === 0 && this.target_y === 0 && this.target_scale === 0 && this.target_glow === 0

        const button_el = this.button_el
        if (!button_el || typeof button_el.animate !== "function") {
            this.snap_state_to_targets()
            if (is_rest_target) {
                this.clear_inline_styles()
            } else {
                this.write_inline_styles(stretch_enabled)
            }
            return
        }

        const track_x = is_spring_settled(
            this.x,
            this.vx,
            this.target_x,
            offset_physics.pos_epsilon,
            offset_physics.vel_epsilon
        )
            ? null
            : sample_spring({
                  from: this.x,
                  to: this.target_x,
                  velocity: this.vx,
                  ...offset_physics,
                  max_duration_ms: SPRING_MAX_DURATION_MS
              })

        const track_y = is_spring_settled(
            this.y,
            this.vy,
            this.target_y,
            offset_physics.pos_epsilon,
            offset_physics.vel_epsilon
        )
            ? null
            : sample_spring({
                  from: this.y,
                  to: this.target_y,
                  velocity: this.vy,
                  ...offset_physics,
                  max_duration_ms: SPRING_MAX_DURATION_MS
              })

        const track_scale = is_spring_settled(
            this.scale_offset,
            this.v_scale,
            this.target_scale,
            scale_physics.pos_epsilon,
            scale_physics.vel_epsilon
        )
            ? null
            : sample_spring({
                  from: this.scale_offset,
                  to: this.target_scale,
                  velocity: this.v_scale,
                  ...scale_physics,
                  max_duration_ms: SPRING_MAX_DURATION_MS
              })

        const has_glow_el = this.mode === "glass" && this.highlight_el !== null
        const track_glow =
            !has_glow_el ||
            is_spring_settled(
                this.glow,
                this.v_glow,
                this.target_glow,
                glow_physics.pos_epsilon,
                glow_physics.vel_epsilon
            )
                ? null
                : sample_spring({
                      from: this.glow,
                      to: this.target_glow,
                      velocity: this.v_glow,
                      ...glow_physics,
                      max_duration_ms: SPRING_MAX_DURATION_MS
                  })

        const duration_ms = Math.max(
            track_x?.duration_ms ?? 0,
            track_y?.duration_ms ?? 0,
            track_scale?.duration_ms ?? 0,
            track_glow?.duration_ms ?? 0
        )

        if (duration_ms <= 0) {
            this.snap_state_to_targets()
            if (is_rest_target) {
                this.clear_inline_styles()
            } else {
                this.write_inline_styles(stretch_enabled)
            }
            return
        }

        this.clear_inline_styles()

        const steps = Math.max(1, Math.ceil(duration_ms / SPRING_SAMPLE_DT_MS))
        const base_x = track_x ? this.x : this.target_x
        const base_y = track_y ? this.y : this.target_y
        const base_scale = track_scale ? this.scale_offset : this.target_scale
        const base_glow = track_glow ? this.glow : this.target_glow

        const transform_keyframes: Keyframe[] = []
        const glow_keyframes: Keyframe[] = []

        for (let step = 0; step <= steps; step += 1) {
            const t_ms = Math.min(duration_ms, step * SPRING_SAMPLE_DT_MS)
            const sx = track_x ? evaluate_spring_track(track_x, t_ms).value : base_x
            const sy = track_y ? evaluate_spring_track(track_y, t_ms).value : base_y
            const sc = track_scale ? evaluate_spring_track(track_scale, t_ms).value : base_scale
            transform_keyframes.push({
                transform: format_button_transform(sx, sy, sc, this.mode, stretch_enabled)
            })

            if (has_glow_el && (track_glow || base_glow > 0.001)) {
                const sg = track_glow ? evaluate_spring_track(track_glow, t_ms).value : base_glow
                glow_keyframes.push({ opacity: clamp(sg, 0, 1).toFixed(4) })
            }
        }

        const anim = button_el.animate(transform_keyframes, {
            duration: duration_ms,
            easing: "linear",
            fill: "forwards"
        })

        let glow_anim: Animation | null = null
        if (has_glow_el && this.highlight_el && glow_keyframes.length > 0) {
            glow_anim = this.highlight_el.animate(glow_keyframes, {
                duration: duration_ms,
                easing: "linear",
                fill: "forwards"
            })
        }

        const keep_final = !is_rest_target
        const track_set: ActiveTrackSet = {
            anim,
            glow_anim,
            start_time_ms: performance.now(),
            duration_ms,
            track_x,
            track_y,
            track_scale,
            track_glow,
            base_x,
            base_y,
            base_scale,
            base_glow,
            keep_final
        }

        this.active_tracks = track_set

        anim.onfinish = () => {
            if (this.active_tracks !== track_set) return
            this.snap_state_to_targets()
            if (!keep_final) {
                this.cancel_active_tracks()
                this.clear_inline_styles()
            }
        }
    }

    // ============================================================================
    // Interactive rAF Loop (Live Drag & Magnetic Hover)
    // ============================================================================

    private enter_interactive_raf(): void {
        if (this.raf_id !== null) return

        this.sync_state_from_active()
        this.cancel_active_tracks()
        this.write_inline_styles(Boolean(this.press_session?.has_dragged))
        this.raf_last_time = null
        this.raf_id = requestAnimationFrame(this.interactive_tick)
    }

    private readonly interactive_tick = (timestamp: number): void => {
        this.raf_id = null

        const raw_dt_s = this.raf_last_time === null ? 1 / 60 : (timestamp - this.raf_last_time) / 1000
        this.raf_last_time = timestamp
        const dt_s = clamp(raw_dt_s, 0.001, SPRING_MAX_FRAME_DT_S)

        const is_pressing = this.press_session !== null || this.is_keyboard_pressed
        const offset_physics = is_pressing ? OFFSET_FOLLOW_PHYSICS : HOVER_OFFSET_FOLLOW_PHYSICS
        const scale_physics = is_pressing
            ? this.mode === "glass"
                ? GLASS_LIFT_PHYSICS
                : PRESS_DOWN_PHYSICS
            : HOVER_SCALE_PHYSICS
        const glow_physics = this.target_glow >= this.glow ? GLOW_UP_PHYSICS : GLOW_DOWN_PHYSICS

        const next_x = step_spring({ value: this.x, velocity: this.vx }, this.target_x, dt_s, offset_physics)
        const next_y = step_spring({ value: this.y, velocity: this.vy }, this.target_y, dt_s, offset_physics)
        const next_scale = step_spring(
            { value: this.scale_offset, velocity: this.v_scale },
            this.target_scale,
            dt_s,
            scale_physics
        )
        const next_glow =
            this.mode === "glass"
                ? step_spring({ value: this.glow, velocity: this.v_glow }, this.target_glow, dt_s, glow_physics)
                : { value: 0, velocity: 0 }

        this.x = next_x.value
        this.vx = next_x.velocity
        this.y = next_y.value
        this.vy = next_y.velocity
        this.scale_offset = next_scale.value
        this.v_scale = next_scale.velocity
        this.glow = next_glow.value
        this.v_glow = next_glow.velocity

        const stretch_enabled = Boolean(this.press_session?.has_dragged)
        this.write_inline_styles(stretch_enabled)

        const settled =
            is_spring_settled(this.x, this.vx, this.target_x, offset_physics.pos_epsilon, offset_physics.vel_epsilon) &&
            is_spring_settled(this.y, this.vy, this.target_y, offset_physics.pos_epsilon, offset_physics.vel_epsilon) &&
            is_spring_settled(
                this.scale_offset,
                this.v_scale,
                this.target_scale,
                scale_physics.pos_epsilon,
                scale_physics.vel_epsilon
            ) &&
            (this.mode !== "glass" ||
                is_spring_settled(
                    this.glow,
                    this.v_glow,
                    this.target_glow,
                    glow_physics.pos_epsilon,
                    glow_physics.vel_epsilon
                ))

        if (settled) {
            this.snap_state_to_targets()
            if (this.target_x === 0 && this.target_y === 0 && this.target_scale === 0 && this.target_glow === 0) {
                this.clear_inline_styles()
            } else {
                this.write_inline_styles(stretch_enabled)
            }
            return
        }

        this.raf_id = requestAnimationFrame(this.interactive_tick)
    }

    // ============================================================================
    // State Readout & Resource Helpers
    // ============================================================================

    private sync_state_from_active(): void {
        const tracks = this.active_tracks
        if (!tracks) return

        const anim_time = tracks.anim.currentTime
        const elapsed_ms =
            typeof anim_time === "number" && Number.isFinite(anim_time)
                ? clamp(anim_time, 0, tracks.duration_ms)
                : clamp(performance.now() - tracks.start_time_ms, 0, tracks.duration_ms)

        const sx: SpringState = tracks.track_x
            ? evaluate_spring_track(tracks.track_x, elapsed_ms)
            : { value: tracks.base_x, velocity: 0 }
        const sy: SpringState = tracks.track_y
            ? evaluate_spring_track(tracks.track_y, elapsed_ms)
            : { value: tracks.base_y, velocity: 0 }
        const sc: SpringState = tracks.track_scale
            ? evaluate_spring_track(tracks.track_scale, elapsed_ms)
            : { value: tracks.base_scale, velocity: 0 }
        const sg: SpringState = tracks.track_glow
            ? evaluate_spring_track(tracks.track_glow, elapsed_ms)
            : { value: tracks.base_glow, velocity: 0 }

        this.x = sx.value
        this.vx = sx.velocity
        this.y = sy.value
        this.vy = sy.velocity
        this.scale_offset = sc.value
        this.v_scale = sc.velocity
        this.glow = sg.value
        this.v_glow = sg.velocity
    }

    private apply_reduced_motion_state(): void {
        this.stop_raf()
        this.cancel_active_tracks()
        this.x = 0
        this.vx = 0
        this.y = 0
        this.vy = 0
        this.scale_offset = 0
        this.v_scale = 0

        const is_pressing = this.press_session !== null || this.is_keyboard_pressed
        const target_glow =
            this.mode === "glass" ? (is_pressing ? 1 : this.is_hovered ? GLASS_HOVER_GLOW_OPACITY : 0) : 0
        this.glow = target_glow
        this.v_glow = 0

        if (this.button_el && this.button_el.style.transform !== "") {
            this.button_el.style.transform = ""
        }
        if (this.highlight_el) {
            this.highlight_el.style.opacity = target_glow > 0.001 ? target_glow.toFixed(4) : ""
        }
    }

    private snap_state_to_targets(): void {
        this.x = this.target_x
        this.vx = 0
        this.y = this.target_y
        this.vy = 0
        this.scale_offset = this.target_scale
        this.v_scale = 0
        this.glow = this.target_glow
        this.v_glow = 0
    }

    private measure_button(): void {
        const el = this.button_el
        if (!el) return
        const width = el.offsetWidth || el.getBoundingClientRect().width
        const height = el.offsetHeight || el.getBoundingClientRect().height
        const max_dim = Math.max(width, height)
        if (max_dim > 0) {
            this.measured_max_dim = max_dim
        }
    }

    private write_inline_styles(stretch_enabled: boolean): void {
        if (this.button_el) {
            this.button_el.style.transform = format_button_transform(
                this.x,
                this.y,
                this.scale_offset,
                this.mode,
                stretch_enabled
            )
        }
        if (this.mode === "glass" && this.highlight_el) {
            this.highlight_el.style.opacity = this.glow > 0.001 ? clamp(this.glow, 0, 1).toFixed(4) : ""
        }
    }

    private clear_inline_styles(): void {
        if (this.button_el && this.button_el.style.transform !== "") {
            this.button_el.style.transform = ""
        }
        if (this.highlight_el && this.highlight_el.style.opacity !== "") {
            this.highlight_el.style.opacity = ""
        }
    }

    private cancel_active_tracks(): void {
        const tracks = this.active_tracks
        if (!tracks) return
        this.active_tracks = null
        tracks.anim.onfinish = null
        tracks.anim.cancel()
        if (tracks.glow_anim) {
            tracks.glow_anim.onfinish = null
            tracks.glow_anim.cancel()
        }
    }

    private stop_raf(): void {
        if (this.raf_id !== null) {
            cancelAnimationFrame(this.raf_id)
            this.raf_id = null
        }
        this.raf_last_time = null
    }

    private clear_release_dwell_timer(): void {
        if (this.release_dwell_timer !== null) {
            window.clearTimeout(this.release_dwell_timer)
            this.release_dwell_timer = null
        }
    }

    private cleanup_press_session(): void {
        if (!this.press_session) return
        const session = this.press_session
        this.press_session = null
        session.cleanup_window()
    }
}

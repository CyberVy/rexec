import { SPRING_SAMPLE_DT_MS, is_spring_settled, run_spring_animation, step_spring } from "@/infra"
import type { SpringAnimationHandle, SpringAnimationTarget, SpringPhysics, SpringState } from "@/infra"

const MIN_LIFT_DWELL_MS = 220
const LIFT_RETAP_IMPULSE = -21
const LIFT_RETAP_THRESHOLD = 0.25
const SHELL_LIFT_SCALE_X = 0.028
const SHELL_LIFT_SCALE_Y = 0.04
const PILL_LIFT_SCALE_X = 0.24
const PILL_LIFT_SCALE_Y = 0.34
const SPRING_MAX_TRAJECTORY_MS = 1600
const SPRING_MAX_FRAME_DT_S = 0.032
const SPRING_MAX_VELOCITY_PX_S = 1800
const SPRING_VELOCITY_STRETCH_FACTOR = 0.000105
const SPRING_MAX_VELOCITY_STRETCH = 0.065
const ITEM_LENS_MAX_MAGNIFY = 0.075
const ITEM_LENS_RADIUS_RATIO = 0.92

const REDUCED_MOTION_QUERY =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null

function prefers_reduced_motion(): boolean {
    return REDUCED_MOTION_QUERY?.matches ?? false
}

const SNAP_X_PHYSICS: SpringPhysics = {
    stiffness: 250,
    damping: 24.5,
    pos_epsilon: 0.2,
    vel_epsilon: 2
}

const DRAG_X_PHYSICS: SpringPhysics = {
    stiffness: 1400,
    damping: 74
}

const LIFT_UP_PHYSICS: SpringPhysics = {
    stiffness: 290,
    damping: 27,
    pos_epsilon: 0.002,
    vel_epsilon: 0.02,
    min: 0
}

const LIFT_DOWN_PHYSICS: SpringPhysics = {
    stiffness: 210,
    damping: 26,
    pos_epsilon: 0.002,
    vel_epsilon: 0.02,
    min: 0
}

function format_indicator_transform(x: number, vx: number, reduced: boolean): string {
    const stretch = reduced ? 0 : Math.min(Math.abs(vx) * SPRING_VELOCITY_STRETCH_FACTOR, SPRING_MAX_VELOCITY_STRETCH)
    if (stretch > 0.001) {
        const scale_x = (1 + stretch).toFixed(4)
        const scale_y = (1 - stretch * 0.45).toFixed(4)
        return `translate3d(${x.toFixed(2)}px, 0, 0) scale(${scale_x}, ${scale_y})`
    }
    return `translate3d(${x.toFixed(2)}px, 0, 0)`
}

function format_scale_pair(lift: number, scale_x_delta: number, scale_y_delta: number): string {
    const scale_x = (1 + lift * scale_x_delta).toFixed(4)
    const scale_y = (1 + lift * scale_y_delta).toFixed(4)
    return `${scale_x} ${scale_y}`
}

function format_transform_scale(lift: number, scale_x_delta: number, scale_y_delta: number): string {
    const scale_x = (1 + lift * scale_x_delta).toFixed(4)
    const scale_y = (1 + lift * scale_y_delta).toFixed(4)
    return `scale(${scale_x}, ${scale_y})`
}

function compute_item_lens_scale(item_index: number, pill_x: number, cell_width: number, lift: number): number {
    if (cell_width <= 0 || lift <= 0.001) return 1
    const pill_center = pill_x + cell_width / 2
    const radius = cell_width * ITEM_LENS_RADIUS_RATIO
    const dist = Math.abs(pill_center - (item_index + 0.5) * cell_width)
    if (dist >= radius) return 1
    const proximity = 0.5 * (1 + Math.cos((Math.PI * dist) / radius))
    return 1 + proximity * lift * ITEM_LENS_MAX_MAGNIFY
}

function cancel_animation(anim: Animation | null): void {
    if (!anim) return
    anim.onfinish = null
    anim.cancel()
}

export type SpringMode = "snap" | "drag"

export interface BottomToolbarSpringTargets {
    shell: HTMLDivElement | null
    indicator: HTMLDivElement | null
    indicator_pill: HTMLDivElement | null
    indicator_glow: HTMLDivElement | null
    item_contents: Array<HTMLSpanElement | null>
}

/**
 * Hybrid compositor + interactive spring animator for BottomFloatingToolbar.
 *
 * - Autonomous natural transitions (`snap` slide, press-lift, glow, and lens magnification)
 *   pre-integrate the spring ODE into sampled Web Animations API keyframes so they run on
 *   the browser's compositor thread and remain smooth even while heavy screen switches occupy
 *   the main thread.
 * - Interactive `drag` scrubbing tracks live `pointermove` targets via `requestAnimationFrame`
 *   and hands off seamlessly to compositor trajectories on release.
 */
export class BottomToolbarSpring {
    public readonly targets: BottomToolbarSpringTargets = {
        shell: null,
        indicator: null,
        indicator_pill: null,
        indicator_glow: null,
        item_contents: []
    }

    private readonly measure_cell_width: () => number
    private x = 0
    private vx = 0
    private target_x = 0
    private cell_width = 0
    private lift = 0
    private lift_v = 0
    private lift_target: 0 | 1 = 0

    // Interactive drag rAF state
    private drag_raf_id: number | null = null
    private drag_last_time: number | null = null

    // Autonomous compositor WAAPI tracks (decoupled so release_lift never interrupts an in-flight slide)
    private x_anim: SpringAnimationHandle | null = null
    private lift_anim: SpringAnimationHandle | null = null
    private lens_anims: Animation[] = []

    // Lift dwell timer
    private lift_started_at = 0
    private lift_release_timer: number | null = null

    // Tracks whether newly-created WAAPI animations have been painted/committed to the compositor
    private has_pending_commit = false
    private commit_raf_id: number | null = null
    private commit_timer_id: number | null = null
    private pending_commit_callbacks: Array<() => void> = []

    constructor(measure_cell_width: () => number) {
        this.measure_cell_width = measure_cell_width
    }

    public get_shell_scale_x(): number {
        if (prefers_reduced_motion()) return 1
        return 1 + this.read_current_lift().value * SHELL_LIFT_SCALE_X
    }

    /**
     * Runs `callback` once any newly-started compositor animation has committed its first frame.
     * Invokes synchronously when no compositor commit is pending (e.g. normal taps held > 1 frame).
     */
    public when_motion_committed(callback: () => void): () => void {
        if (!this.has_pending_commit) {
            callback()
            return () => {}
        }

        this.pending_commit_callbacks.push(callback)
        return () => {
            const index = this.pending_commit_callbacks.indexOf(callback)
            if (index >= 0) {
                this.pending_commit_callbacks.splice(index, 1)
            }
        }
    }

    public spring_to(target_x: number, mode: SpringMode, fallback_from_x?: number, cell_width?: number): void {
        this.resolve_cell_width(cell_width)

        if (prefers_reduced_motion()) {
            this.x = target_x
            this.vx = 0
            this.target_x = target_x
            this.cancel_x_track()
            this.cancel_lens_anims()
            this.clear_item_lens_scales()
            if (mode === "drag") {
                this.stop_drag_raf()
                this.write_inline_indicator_transform(target_x, 0, true)
            } else {
                this.stop(true)
            }
            return
        }

        if (mode === "drag") {
            this.enter_drag_mode(target_x, fallback_from_x)
            return
        }

        this.start_snap_x(target_x, fallback_from_x)
    }

    public begin_lift(timestamp: number, cell_width?: number, fallback_x?: number): void {
        this.clear_lift_release_timer()
        this.lift_started_at = timestamp
        this.set_lift_target(1, cell_width, fallback_x, true)
    }

    public release_lift(timestamp?: number): void {
        this.clear_lift_release_timer()
        if (timestamp === undefined || prefers_reduced_motion()) {
            this.set_lift_target(0)
            return
        }

        const elapsed = Math.max(0, timestamp - this.lift_started_at)
        const remaining = MIN_LIFT_DWELL_MS - elapsed
        if (remaining <= 0) {
            this.set_lift_target(0)
            return
        }

        this.lift_release_timer = window.setTimeout(() => {
            this.lift_release_timer = null
            this.set_lift_target(0)
        }, remaining)
    }

    public stop(clear_inline_transform: boolean, reset_lift = false): void {
        this.stop_drag_raf()
        this.cancel_x_track()
        this.cancel_lens_anims()
        this.clear_commit_barrier()
        this.vx = 0

        if (reset_lift) {
            this.clear_lift_release_timer()
            this.cancel_lift_track()
            this.lift = 0
            this.lift_v = 0
            this.lift_target = 0
            this.write_inline_lift_styles(0, false)
            this.clear_item_lens_scales()
        } else if (this.lift_target === 0 && !this.lift_anim) {
            this.clear_item_lens_scales()
        }

        if (clear_inline_transform && this.targets.indicator) {
            this.targets.indicator.style.transform = ""
        }
    }

    public dispose(): void {
        this.stop(false, true)
    }

    // ============================================================================
    // Autonomous Compositor Mode (WAAPI)
    // ============================================================================

    private start_snap_x(target_x: number, fallback_from_x?: number): void {
        const was_dragging = this.drag_raf_id !== null
        if (was_dragging) {
            this.stop_drag_raf()
        }

        const x_was_active = was_dragging || this.x_anim !== null
        const current_x = x_was_active ? this.read_current_x() : { value: fallback_from_x ?? this.x, velocity: 0 }

        this.cancel_x_track()
        this.clear_inline_indicator_transform()

        this.x = current_x.value
        this.vx = Math.max(-SPRING_MAX_VELOCITY_PX_S, Math.min(SPRING_MAX_VELOCITY_PX_S, current_x.velocity))
        this.target_x = target_x

        // If transitioning out of interactive drag, transfer live lift state to compositor WAAPI too.
        if (was_dragging) {
            this.write_inline_lift_styles(0, false)
            this.clear_item_lens_scales()
            this.start_compositor_lift()
        }

        if (is_spring_settled(this.x, this.vx, target_x, SNAP_X_PHYSICS.pos_epsilon, SNAP_X_PHYSICS.vel_epsilon)) {
            this.x = target_x
            this.vx = 0
            this.rebuild_compositor_lens()
            return
        }

        const indicator_el = this.targets.indicator
        if (!indicator_el) {
            this.x = target_x
            this.vx = 0
            return
        }

        let handle: SpringAnimationHandle | null = null
        handle = run_spring_animation({
            from: this.x,
            to: target_x,
            velocity: this.vx,
            ...SNAP_X_PHYSICS,
            max_duration_ms: SPRING_MAX_TRAJECTORY_MS,
            targets: [
                {
                    element: indicator_el,
                    format_keyframe: ({ value, velocity }) => ({
                        transform: format_indicator_transform(value, velocity, false)
                    })
                }
            ],
            on_finish: () => {
                if (this.x_anim !== handle) return
                this.x_anim = null
                this.x = target_x
                this.vx = 0
            }
        })

        if (!handle) {
            this.x = target_x
            this.vx = 0
            return
        }

        this.x_anim = handle
        this.rebuild_compositor_lens()
        this.mark_commit_pending()
    }

    private set_lift_target(
        next_target: 0 | 1,
        cell_width?: number,
        fallback_x?: number,
        allow_retap_impulse = false
    ): void {
        this.lift_target = next_target

        if (prefers_reduced_motion()) {
            this.cancel_lift_track()
            this.cancel_lens_anims()
            this.lift = next_target
            this.lift_v = 0
            this.write_inline_lift_styles(next_target, true)
            this.clear_item_lens_scales()
            return
        }

        this.resolve_cell_width(cell_width)

        if (this.drag_raf_id === null && this.x_anim === null && fallback_x !== undefined) {
            this.x = fallback_x
            this.target_x = fallback_x
            this.vx = 0
        }

        const current_lift = this.read_current_lift()
        this.lift = current_lift.value
        this.lift_v = current_lift.velocity

        // Inject an elastic recoil impulse when tapping an already-lifted pill
        // so rapid repeated taps produce a distinct dip-and-rebound pulse on every tap.
        if (allow_retap_impulse && next_target === 1 && this.lift > LIFT_RETAP_THRESHOLD) {
            this.lift_v = Math.min(this.lift_v, LIFT_RETAP_IMPULSE * Math.min(this.lift, 1))
        }

        if (this.drag_raf_id !== null) {
            return
        }

        this.start_compositor_lift()
        this.rebuild_compositor_lens()
    }

    private start_compositor_lift(): void {
        this.cancel_lift_track()
        this.write_inline_lift_styles(0, false)

        const physics = this.lift_target === 1 ? LIFT_UP_PHYSICS : LIFT_DOWN_PHYSICS
        if (is_spring_settled(this.lift, this.lift_v, this.lift_target, physics.pos_epsilon, physics.vel_epsilon)) {
            this.lift = this.lift_target
            this.lift_v = 0
            if (this.lift_target === 1) {
                this.write_inline_lift_styles(1, false)
            }
            return
        }

        const targets: SpringAnimationTarget[] = []
        if (this.targets.shell) {
            targets.push({
                element: this.targets.shell,
                format_keyframe: ({ value }) => ({
                    scale: format_scale_pair(value, SHELL_LIFT_SCALE_X, SHELL_LIFT_SCALE_Y)
                })
            })
        }
        if (this.targets.indicator_pill) {
            targets.push({
                element: this.targets.indicator_pill,
                format_keyframe: ({ value }) => ({
                    transform: format_transform_scale(value, PILL_LIFT_SCALE_X, PILL_LIFT_SCALE_Y)
                })
            })
        }
        if (this.targets.indicator_glow) {
            targets.push({
                element: this.targets.indicator_glow,
                format_keyframe: ({ value }) => ({
                    opacity: Math.min(1, Math.max(0, value)).toFixed(4)
                })
            })
        }

        const target_value = this.lift_target
        let handle: SpringAnimationHandle | null = null
        handle = run_spring_animation({
            from: this.lift,
            to: target_value,
            velocity: this.lift_v,
            ...physics,
            max_duration_ms: SPRING_MAX_TRAJECTORY_MS,
            targets,
            keep_final: target_value === 1,
            on_finish: () => {
                if (this.lift_anim !== handle) return
                this.lift = target_value
                this.lift_v = 0
                if (target_value === 0) {
                    this.lift_anim = null
                }
            }
        })

        if (!handle) {
            this.lift = target_value
            this.lift_v = 0
            return
        }

        this.lift_anim = handle
        this.mark_commit_pending()
    }

    private rebuild_compositor_lens(): void {
        this.cancel_lens_anims()
        this.clear_item_lens_scales()

        if (prefers_reduced_motion() || this.cell_width <= 0) return

        const x_anim = this.x_anim
        const lift_anim = this.lift_anim
        const x_elapsed_ms = x_anim ? x_anim.get_elapsed_ms() : 0
        const lift_elapsed_ms = lift_anim ? lift_anim.get_elapsed_ms() : 0
        const x_remaining_ms = x_anim ? Math.max(0, x_anim.duration_ms - x_elapsed_ms) : 0
        const lift_remaining_ms = lift_anim ? Math.max(0, lift_anim.duration_ms - lift_elapsed_ms) : 0
        const total_ms = Math.max(x_remaining_ms, lift_remaining_ms)

        if (total_ms <= 0) {
            if (this.lift_target === 1) {
                this.write_inline_item_lens_scales(this.x, this.cell_width, this.lift)
            }
            return
        }

        const steps = Math.max(1, Math.ceil(total_ms / SPRING_SAMPLE_DT_MS))
        const keep_final = this.lift_target === 1
        const cell_width = this.cell_width
        const static_x = this.x
        const static_lift = this.lift

        for (let index = 0; index < this.targets.item_contents.length; index += 1) {
            const el = this.targets.item_contents[index]
            if (!el || typeof el.animate !== "function") continue

            let max_scale = 1
            const keyframes: Keyframe[] = []
            for (let step = 0; step <= steps; step += 1) {
                const dt_ms = Math.min(total_ms, step * SPRING_SAMPLE_DT_MS)
                const px = x_anim ? x_anim.evaluate(x_elapsed_ms + dt_ms).value : static_x
                const plift = lift_anim ? lift_anim.evaluate(lift_elapsed_ms + dt_ms).value : static_lift
                const scale = compute_item_lens_scale(index, px, cell_width, plift)
                if (scale > max_scale) max_scale = scale
                keyframes.push({
                    transform: scale > 1.0005 ? `scale(${scale.toFixed(4)})` : "scale(1)"
                })
            }

            if (max_scale <= 1.0005) continue

            const anim = el.animate(keyframes, {
                duration: total_ms,
                easing: "linear",
                fill: "forwards"
            })
            if (!keep_final) {
                anim.onfinish = () => {
                    const idx = this.lens_anims.indexOf(anim)
                    if (idx >= 0) {
                        this.lens_anims.splice(idx, 1)
                    }
                    cancel_animation(anim)
                }
            }
            this.lens_anims.push(anim)
        }
    }

    // ============================================================================
    // Interactive Scrub Mode (Main-Thread rAF while dragging)
    // ============================================================================

    private enter_drag_mode(target_x: number, fallback_from_x?: number): void {
        if (this.drag_raf_id === null) {
            const current_x = this.x_anim ? this.read_current_x() : { value: fallback_from_x ?? this.x, velocity: 0 }
            const current_lift = this.read_current_lift()

            this.cancel_x_track()
            this.cancel_lift_track()
            this.cancel_lens_anims()
            this.clear_commit_barrier()

            this.x = current_x.value
            this.vx = current_x.velocity
            this.lift = current_lift.value
            this.lift_v = current_lift.velocity
        }

        this.target_x = target_x
        this.vx = Math.max(-SPRING_MAX_VELOCITY_PX_S, Math.min(SPRING_MAX_VELOCITY_PX_S, this.vx))

        this.write_inline_indicator_transform(this.x, this.vx, false)
        this.write_inline_lift_styles(this.lift, false)
        this.write_inline_item_lens_scales(this.x, this.cell_width, this.lift)

        if (this.drag_raf_id === null) {
            this.drag_last_time = null
            this.drag_raf_id = requestAnimationFrame(this.drag_tick)
        }
    }

    private readonly drag_tick = (timestamp: number): void => {
        this.drag_raf_id = null

        const raw_dt_s = this.drag_last_time === null ? 1 / 60 : (timestamp - this.drag_last_time) / 1000
        this.drag_last_time = timestamp
        const clamped_dt_s = Math.min(Math.max(raw_dt_s, 0.001), SPRING_MAX_FRAME_DT_S)

        const lift_physics = this.lift_target > 0.5 ? LIFT_UP_PHYSICS : LIFT_DOWN_PHYSICS
        const next_x = step_spring({ value: this.x, velocity: this.vx }, this.target_x, clamped_dt_s, DRAG_X_PHYSICS)
        const next_lift = step_spring(
            { value: this.lift, velocity: this.lift_v },
            this.lift_target,
            clamped_dt_s,
            lift_physics
        )
        this.x = next_x.value
        this.vx = next_x.velocity
        this.lift = next_lift.value
        this.lift_v = next_lift.velocity

        this.write_inline_indicator_transform(this.x, this.vx, false)
        this.write_inline_lift_styles(this.lift, false)
        this.write_inline_item_lens_scales(this.x, this.cell_width, this.lift)
        this.drag_raf_id = requestAnimationFrame(this.drag_tick)
    }

    // ============================================================================
    // State Readout & Resource Helpers
    // ============================================================================

    private read_current_x(): SpringState {
        if (this.x_anim) {
            return this.x_anim.evaluate()
        }
        return { value: this.x, velocity: this.vx }
    }

    private read_current_lift(): SpringState {
        if (this.lift_anim) {
            return this.lift_anim.evaluate()
        }
        return { value: this.lift, velocity: this.lift_v }
    }

    private mark_commit_pending(): void {
        this.has_pending_commit = true
        if (this.commit_raf_id !== null) return
        if (this.commit_timer_id !== null) {
            window.clearTimeout(this.commit_timer_id)
            this.commit_timer_id = null
        }

        // rAF fires inside the frame rendering update; the macrotask immediately after runs
        // once Paint + Compositor Commit have handed the WAAPI animation to the compositor thread.
        this.commit_raf_id = requestAnimationFrame(() => {
            this.commit_raf_id = null
            this.commit_timer_id = window.setTimeout(() => {
                this.commit_timer_id = null
                this.has_pending_commit = false
                const callbacks = this.pending_commit_callbacks.splice(0)
                for (const cb of callbacks) {
                    cb()
                }
            }, 0)
        })
    }

    private clear_commit_barrier(): void {
        this.has_pending_commit = false
        if (this.commit_raf_id !== null) {
            cancelAnimationFrame(this.commit_raf_id)
            this.commit_raf_id = null
        }
        if (this.commit_timer_id !== null) {
            window.clearTimeout(this.commit_timer_id)
            this.commit_timer_id = null
        }
        this.pending_commit_callbacks.length = 0
    }

    private stop_drag_raf(): void {
        if (this.drag_raf_id !== null) {
            cancelAnimationFrame(this.drag_raf_id)
            this.drag_raf_id = null
        }
        this.drag_last_time = null
    }

    private cancel_x_track(): void {
        if (!this.x_anim) return
        const anim = this.x_anim
        this.x_anim = null
        anim.cancel()
    }

    private cancel_lift_track(): void {
        if (!this.lift_anim) return
        const anim = this.lift_anim
        this.lift_anim = null
        anim.cancel()
    }

    private cancel_lens_anims(): void {
        const anims = this.lens_anims
        this.lens_anims = []
        for (const anim of anims) {
            cancel_animation(anim)
        }
    }

    private clear_lift_release_timer(): void {
        if (this.lift_release_timer !== null) {
            window.clearTimeout(this.lift_release_timer)
            this.lift_release_timer = null
        }
    }

    private resolve_cell_width(cell_width?: number): void {
        if (cell_width !== undefined && cell_width > 0) {
            this.cell_width = cell_width
        } else if (this.cell_width <= 0) {
            this.cell_width = this.measure_cell_width()
        }
    }

    private write_inline_indicator_transform(x: number, vx: number, reduced: boolean): void {
        const indicator_el = this.targets.indicator
        if (!indicator_el) return
        indicator_el.style.transform = format_indicator_transform(x, vx, reduced)
    }

    private clear_inline_indicator_transform(): void {
        const indicator_el = this.targets.indicator
        if (indicator_el && indicator_el.style.transform !== "") {
            indicator_el.style.transform = ""
        }
    }

    private write_inline_lift_styles(lift: number, reduced: boolean): void {
        const shell_el = this.targets.shell
        if (shell_el) {
            if (!reduced && lift > 0.001) {
                shell_el.style.scale = format_scale_pair(lift, SHELL_LIFT_SCALE_X, SHELL_LIFT_SCALE_Y)
            } else if (shell_el.style.scale !== "") {
                shell_el.style.scale = ""
            }
        }

        const pill_el = this.targets.indicator_pill
        if (pill_el) {
            if (!reduced && lift > 0.001) {
                pill_el.style.transform = format_transform_scale(lift, PILL_LIFT_SCALE_X, PILL_LIFT_SCALE_Y)
            } else if (pill_el.style.transform !== "") {
                pill_el.style.transform = ""
            }
        }

        const glow_el = this.targets.indicator_glow
        if (glow_el) {
            if (lift > 0.001) {
                glow_el.style.opacity = Math.min(1, lift).toFixed(4)
            } else if (glow_el.style.opacity !== "") {
                glow_el.style.opacity = ""
            }
        }
    }

    private clear_item_lens_scales(): void {
        for (const el of this.targets.item_contents) {
            if (el && el.style.transform !== "") {
                el.style.transform = ""
            }
        }
    }

    private write_inline_item_lens_scales(pill_x: number, cell_width: number, lift: number): void {
        if (prefers_reduced_motion() || cell_width <= 0 || lift <= 0.001) {
            this.clear_item_lens_scales()
            return
        }

        for (let index = 0; index < this.targets.item_contents.length; index += 1) {
            const el = this.targets.item_contents[index]
            if (!el) continue
            const scale = compute_item_lens_scale(index, pill_x, cell_width, lift)
            el.style.transform = scale > 1.0005 ? `scale(${scale.toFixed(4)})` : ""
        }
    }
}

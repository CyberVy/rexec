const MIN_LIFT_DWELL_MS = 220
const SNAP_SPRING_STIFFNESS = 250
const SNAP_SPRING_DAMPING = 24.5
const DRAG_SPRING_STIFFNESS = 1400
const DRAG_SPRING_DAMPING = 74
const LIFT_UP_STIFFNESS = 290
const LIFT_UP_DAMPING = 27
const LIFT_DOWN_STIFFNESS = 210
const LIFT_DOWN_DAMPING = 26
const LIFT_RETAP_IMPULSE = -21
const LIFT_RETAP_THRESHOLD = 0.25
const SHELL_LIFT_SCALE_X = 0.028
const SHELL_LIFT_SCALE_Y = 0.04
const PILL_LIFT_SCALE_X = 0.24
const PILL_LIFT_SCALE_Y = 0.34
const SPRING_MAX_SUBSTEP_S = 1 / 120
const SPRING_SAMPLE_DT_MS = SPRING_MAX_SUBSTEP_S * 1000
const SPRING_MAX_TRAJECTORY_S = 1.6
const SPRING_MAX_FRAME_DT_S = 0.032
const SPRING_MAX_VELOCITY_PX_S = 1800
const SPRING_SETTLE_POS_EPSILON = 0.2
const SPRING_SETTLE_VEL_EPSILON = 2
const LIFT_SETTLE_EPSILON = 0.002
const LIFT_SETTLE_VEL_EPSILON = 0.02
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

interface Spring1DState {
    value: number
    velocity: number
}

interface Spring1DParams {
    stiffness: number
    damping: number
    pos_epsilon: number
    vel_epsilon: number
    clamp_min?: number
}

interface SampledSpringTrack {
    samples: Spring1DState[]
    duration_ms: number
    target: number
    start_time_ms: number
    anim: Animation | null
}

const SNAP_X_PARAMS: Spring1DParams = {
    stiffness: SNAP_SPRING_STIFFNESS,
    damping: SNAP_SPRING_DAMPING,
    pos_epsilon: SPRING_SETTLE_POS_EPSILON,
    vel_epsilon: SPRING_SETTLE_VEL_EPSILON
}

const LIFT_UP_PARAMS: Spring1DParams = {
    stiffness: LIFT_UP_STIFFNESS,
    damping: LIFT_UP_DAMPING,
    pos_epsilon: LIFT_SETTLE_EPSILON,
    vel_epsilon: LIFT_SETTLE_VEL_EPSILON,
    clamp_min: 0
}

const LIFT_DOWN_PARAMS: Spring1DParams = {
    stiffness: LIFT_DOWN_STIFFNESS,
    damping: LIFT_DOWN_DAMPING,
    pos_epsilon: LIFT_SETTLE_EPSILON,
    vel_epsilon: LIFT_SETTLE_VEL_EPSILON,
    clamp_min: 0
}

function is_spring_settled(value: number, velocity: number, target: number, params: Spring1DParams): boolean {
    return Math.abs(target - value) < params.pos_epsilon && Math.abs(velocity) < params.vel_epsilon
}

function sample_spring_1d(initial: Spring1DState, target: number, params: Spring1DParams): SampledSpringTrack {
    let value = initial.value
    let velocity = initial.velocity
    const samples: Spring1DState[] = [{ value, velocity }]
    const max_steps = Math.ceil(SPRING_MAX_TRAJECTORY_S / SPRING_MAX_SUBSTEP_S)

    for (let step = 0; step < max_steps; step += 1) {
        const accel = params.stiffness * (target - value) - params.damping * velocity
        velocity += accel * SPRING_MAX_SUBSTEP_S
        value += velocity * SPRING_MAX_SUBSTEP_S
        if (params.clamp_min !== undefined && value < params.clamp_min) {
            value = params.clamp_min
            if (velocity < 0) velocity = 0
        }

        if (is_spring_settled(value, velocity, target, params)) {
            samples.push({ value: target, velocity: 0 })
            break
        }
        samples.push({ value, velocity })
    }

    if (samples.length === 1 || samples[samples.length - 1].value !== target) {
        samples.push({ value: target, velocity: 0 })
    }

    return {
        samples,
        duration_ms: (samples.length - 1) * SPRING_SAMPLE_DT_MS,
        target,
        start_time_ms: performance.now(),
        anim: null
    }
}

function get_track_elapsed_ms(track: SampledSpringTrack): number {
    const anim_time = track.anim?.currentTime
    if (typeof anim_time === "number" && Number.isFinite(anim_time)) {
        return Math.max(0, Math.min(track.duration_ms, anim_time))
    }
    return Math.max(0, Math.min(track.duration_ms, performance.now() - track.start_time_ms))
}

function evaluate_track_at_ms(track: SampledSpringTrack, elapsed_ms: number): Spring1DState {
    if (elapsed_ms <= 0) return track.samples[0]
    if (elapsed_ms >= track.duration_ms) return { value: track.target, velocity: 0 }

    const exact_index = elapsed_ms / SPRING_SAMPLE_DT_MS
    const low = Math.floor(exact_index)
    const high = Math.min(low + 1, track.samples.length - 1)
    const frac = exact_index - low
    const a = track.samples[low]
    const b = track.samples[high]
    return {
        value: a.value + (b.value - a.value) * frac,
        velocity: a.velocity + (b.velocity - a.velocity) * frac
    }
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
 *   the browser's compositor thread and remain smooth even while heavy view switches occupy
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
    private x_track: SampledSpringTrack | null = null
    private lift_track: SampledSpringTrack | null = null
    private lift_anims: Animation[] = []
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
        } else if (this.lift_target === 0 && !this.lift_track) {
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

        const x_was_active = was_dragging || this.x_track !== null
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

        if (is_spring_settled(this.x, this.vx, target_x, SNAP_X_PARAMS)) {
            this.x = target_x
            this.vx = 0
            this.rebuild_compositor_lens()
            return
        }

        const indicator_el = this.targets.indicator
        if (!indicator_el || typeof indicator_el.animate !== "function") {
            this.x = target_x
            this.vx = 0
            return
        }

        const track = sample_spring_1d({ value: this.x, velocity: this.vx }, target_x, SNAP_X_PARAMS)
        const keyframes: Keyframe[] = track.samples.map((sample) => ({
            transform: format_indicator_transform(sample.value, sample.velocity, false)
        }))
        const anim = indicator_el.animate(keyframes, {
            duration: track.duration_ms,
            easing: "linear",
            fill: "forwards"
        })
        track.anim = anim
        this.x_track = track

        anim.onfinish = () => {
            if (this.x_track?.anim !== anim) return
            this.x_track = null
            this.x = target_x
            this.vx = 0
            cancel_animation(anim)
        }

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

        if (this.drag_raf_id === null && this.x_track === null && fallback_x !== undefined) {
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

        const params = this.lift_target === 1 ? LIFT_UP_PARAMS : LIFT_DOWN_PARAMS
        if (is_spring_settled(this.lift, this.lift_v, this.lift_target, params)) {
            this.lift = this.lift_target
            this.lift_v = 0
            if (this.lift_target === 1) {
                this.write_inline_lift_styles(1, false)
            }
            return
        }

        const track = sample_spring_1d({ value: this.lift, velocity: this.lift_v }, this.lift_target, params)
        const options: KeyframeAnimationOptions = {
            duration: track.duration_ms,
            easing: "linear",
            fill: "forwards"
        }

        const anims: Animation[] = []
        const shell_el = this.targets.shell
        if (shell_el && typeof shell_el.animate === "function") {
            anims.push(
                shell_el.animate(
                    track.samples.map((sample) => ({
                        scale: format_scale_pair(sample.value, SHELL_LIFT_SCALE_X, SHELL_LIFT_SCALE_Y)
                    })),
                    options
                )
            )
        }

        const pill_el = this.targets.indicator_pill
        if (pill_el && typeof pill_el.animate === "function") {
            anims.push(
                pill_el.animate(
                    track.samples.map((sample) => ({
                        transform: format_transform_scale(sample.value, PILL_LIFT_SCALE_X, PILL_LIFT_SCALE_Y)
                    })),
                    options
                )
            )
        }

        const glow_el = this.targets.indicator_glow
        if (glow_el && typeof glow_el.animate === "function") {
            anims.push(
                glow_el.animate(
                    track.samples.map((sample) => ({
                        opacity: Math.min(1, Math.max(0, sample.value)).toFixed(4)
                    })),
                    options
                )
            )
        }

        if (anims.length === 0) {
            this.lift = this.lift_target
            this.lift_v = 0
            return
        }

        const primary_anim = anims[0]
        track.anim = primary_anim
        this.lift_track = track
        this.lift_anims = anims

        const target_value = this.lift_target
        primary_anim.onfinish = () => {
            if (this.lift_track?.anim !== primary_anim) return
            this.lift_track = null
            this.lift = target_value
            this.lift_v = 0
            if (target_value === 0) {
                const finished = this.lift_anims
                this.lift_anims = []
                for (const anim of finished) {
                    cancel_animation(anim)
                }
            }
        }

        this.mark_commit_pending()
    }

    private rebuild_compositor_lens(): void {
        this.cancel_lens_anims()
        this.clear_item_lens_scales()

        if (prefers_reduced_motion() || this.cell_width <= 0) return

        const x_track = this.x_track
        const lift_track = this.lift_track
        const x_elapsed_ms = x_track ? get_track_elapsed_ms(x_track) : 0
        const lift_elapsed_ms = lift_track ? get_track_elapsed_ms(lift_track) : 0
        const x_remaining_ms = x_track ? Math.max(0, x_track.duration_ms - x_elapsed_ms) : 0
        const lift_remaining_ms = lift_track ? Math.max(0, lift_track.duration_ms - lift_elapsed_ms) : 0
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
                const px = x_track ? evaluate_track_at_ms(x_track, x_elapsed_ms + dt_ms).value : static_x
                const plift = lift_track ? evaluate_track_at_ms(lift_track, lift_elapsed_ms + dt_ms).value : static_lift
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
            const current_x = this.x_track ? this.read_current_x() : { value: fallback_from_x ?? this.x, velocity: 0 }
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

        const lift_stiffness = this.lift_target > 0.5 ? LIFT_UP_STIFFNESS : LIFT_DOWN_STIFFNESS
        const lift_damping = this.lift_target > 0.5 ? LIFT_UP_DAMPING : LIFT_DOWN_DAMPING

        let remaining = clamped_dt_s
        while (remaining > 0) {
            const step = Math.min(remaining, SPRING_MAX_SUBSTEP_S)
            const x_accel = DRAG_SPRING_STIFFNESS * (this.target_x - this.x) - DRAG_SPRING_DAMPING * this.vx
            this.vx += x_accel * step
            this.x += this.vx * step

            const lift_accel = lift_stiffness * (this.lift_target - this.lift) - lift_damping * this.lift_v
            this.lift_v += lift_accel * step
            this.lift = Math.max(0, this.lift + this.lift_v * step)

            remaining -= step
        }

        this.write_inline_indicator_transform(this.x, this.vx, false)
        this.write_inline_lift_styles(this.lift, false)
        this.write_inline_item_lens_scales(this.x, this.cell_width, this.lift)
        this.drag_raf_id = requestAnimationFrame(this.drag_tick)
    }

    // ============================================================================
    // State Readout & Resource Helpers
    // ============================================================================

    private read_current_x(): Spring1DState {
        if (this.x_track) {
            return evaluate_track_at_ms(this.x_track, get_track_elapsed_ms(this.x_track))
        }
        return { value: this.x, velocity: this.vx }
    }

    private read_current_lift(): Spring1DState {
        if (this.lift_track) {
            return evaluate_track_at_ms(this.lift_track, get_track_elapsed_ms(this.lift_track))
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
        if (!this.x_track) return
        const anim = this.x_track.anim
        this.x_track = null
        cancel_animation(anim)
    }

    private cancel_lift_track(): void {
        this.lift_track = null
        const anims = this.lift_anims
        this.lift_anims = []
        for (const anim of anims) {
            cancel_animation(anim)
        }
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

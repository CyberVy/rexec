export const SPRING_SAMPLE_DT_S = 1 / 120
export const SPRING_SAMPLE_DT_MS = SPRING_SAMPLE_DT_S * 1000

const DEFAULT_BASE_OMEGA = 18
const DEFAULT_MAX_OMEGA = 32
const DEFAULT_MAX_OPPOSING_VEL_PX_S = 1800
const DEFAULT_SETTLE_POS_EPSILON = 0.5
const DEFAULT_SETTLE_VEL_EPSILON = 15
const DEFAULT_CRITICALLY_DAMPED_MAX_DURATION_MS = 500
const DEFAULT_SPRING_MAX_DURATION_MS = 1600

export interface SpringState {
    value: number
    /** Velocity in unit/s */
    velocity: number
}

export interface SpringPhysics {
    stiffness: number
    damping: number
    pos_epsilon?: number
    vel_epsilon?: number
    min?: number
    max?: number
}

export interface SampleSpringOptions extends SpringPhysics {
    from: number
    to: number
    /** Initial velocity in unit/s (default: 0) */
    velocity?: number
    /** Safety ceiling duration in ms (default: 1600) */
    max_duration_ms?: number
}

export interface CriticallyDampedSpringOptions {
    from: number
    to: number
    /** Initial velocity in unit/s (default: 0) */
    velocity?: number
    /** Optional lower bound clamp for sampled values */
    min?: number
    /** Optional upper bound clamp for sampled values */
    max?: number
    /** Base angular frequency in rad/s (default: 18) */
    base_omega?: number
    /** Upper angular frequency bound in rad/s when adapting to fast flicks near target (default: 32) */
    max_omega?: number
    /** Max velocity magnitude in unit/s when moving opposite to target (default: 1800) */
    max_opposing_velocity?: number
    /** Position settle tolerance in unit (default: 0.5) */
    pos_epsilon?: number
    /** Velocity settle tolerance in unit/s (default: 15) */
    vel_epsilon?: number
    /** Safety ceiling duration in ms (default: 500) */
    max_duration_ms?: number
}

export interface SampledSpringTrack {
    samples: SpringState[]
    duration_ms: number
    target: number
}

export interface SpringAnimationTarget {
    element: HTMLElement
    format_keyframe: (sample: SpringState) => Keyframe
}

export interface SpringAnimationHandle {
    readonly track: SampledSpringTrack
    readonly duration_ms: number
    get_elapsed_ms: () => number
    evaluate: (elapsed_ms?: number) => SpringState
    cancel: () => void
}

export interface PlaySpringTrackOptions {
    track: SampledSpringTrack
    targets: SpringAnimationTarget[]
    /** Keep `fill: "forwards"` active after finishing instead of auto-cancelling (default: false). */
    keep_final?: boolean
    on_finish?: () => void
}

export type RunSpringAnimationOptions = (
    | (SampleSpringOptions & { stiffness: number; damping: number })
    | (CriticallyDampedSpringOptions & { stiffness?: undefined; damping?: undefined })
) & {
    targets: SpringAnimationTarget[]
    keep_final?: boolean
    on_finish?: () => void
}

function clamp_value(value: number, min: number | undefined, max: number | undefined): number {
    let clamped = value
    if (min !== undefined && clamped < min) clamped = min
    if (max !== undefined && clamped > max) clamped = max
    return clamped
}

export function is_spring_settled(
    value: number,
    velocity: number,
    target: number,
    pos_epsilon = DEFAULT_SETTLE_POS_EPSILON,
    vel_epsilon = DEFAULT_SETTLE_VEL_EPSILON
): boolean {
    return Math.abs(target - value) < pos_epsilon && Math.abs(velocity) < vel_epsilon
}

/**
 * Advances a 1D damped harmonic oscillator forward by `dt_s` seconds using semi-implicit Euler
 * substepping at 120Hz (suitable for live interactive `rAF` drag/scrub loops).
 */
export function step_spring(state: SpringState, target: number, dt_s: number, physics: SpringPhysics): SpringState {
    let value = state.value
    let velocity = state.velocity
    let remaining = Math.max(0, dt_s)

    while (remaining > 0) {
        const step = Math.min(remaining, SPRING_SAMPLE_DT_S)
        const accel = physics.stiffness * (target - value) - physics.damping * velocity
        velocity += accel * step
        value += velocity * step

        if (physics.min !== undefined && value < physics.min) {
            value = physics.min
            if (velocity < 0) velocity = 0
        }
        if (physics.max !== undefined && value > physics.max) {
            value = physics.max
            if (velocity > 0) velocity = 0
        }

        remaining -= step
    }

    return { value, velocity }
}

/**
 * Samples a general 1D damped spring (`stiffness`, `damping`) at 120Hz into a compositor-ready track.
 * Supports underdamped (bouncy), critically damped, and overdamped responses as well as zero-displacement impulses.
 */
export function sample_spring({
    from,
    to,
    velocity = 0,
    stiffness,
    damping,
    min,
    max,
    pos_epsilon = DEFAULT_SETTLE_POS_EPSILON,
    vel_epsilon = DEFAULT_SETTLE_VEL_EPSILON,
    max_duration_ms = DEFAULT_SPRING_MAX_DURATION_MS
}: SampleSpringOptions): SampledSpringTrack {
    let value = from
    let vel = velocity
    const samples: SpringState[] = [{ value, velocity: vel }]
    const max_steps = Math.ceil(max_duration_ms / SPRING_SAMPLE_DT_MS)

    for (let step = 0; step < max_steps; step += 1) {
        const accel = stiffness * (to - value) - damping * vel
        vel += accel * SPRING_SAMPLE_DT_S
        value += vel * SPRING_SAMPLE_DT_S

        if (min !== undefined && value < min) {
            value = min
            if (vel < 0) vel = 0
        }
        if (max !== undefined && value > max) {
            value = max
            if (vel > 0) vel = 0
        }

        if (is_spring_settled(value, vel, to, pos_epsilon, vel_epsilon)) {
            samples.push({ value: to, velocity: 0 })
            break
        }
        samples.push({ value, velocity: vel })
    }

    if (samples.length === 1 || samples[samples.length - 1].value !== to) {
        samples.push({ value: to, velocity: 0 })
    }

    return {
        samples,
        duration_ms: Math.max(SPRING_SAMPLE_DT_MS, (samples.length - 1) * SPRING_SAMPLE_DT_MS),
        target: to
    }
}

/**
 * Samples a closed-form critically damped 1D spring at 120Hz carrying initial release velocity.
 *
 * Adapts angular frequency upward when a fast flick nears the target edge so initial
 * momentum is preserved cleanly without overshooting past the target boundary.
 */
export function sample_critically_damped_spring({
    from,
    to,
    velocity = 0,
    min,
    max,
    base_omega = DEFAULT_BASE_OMEGA,
    max_omega = DEFAULT_MAX_OMEGA,
    max_opposing_velocity = DEFAULT_MAX_OPPOSING_VEL_PX_S,
    pos_epsilon = DEFAULT_SETTLE_POS_EPSILON,
    vel_epsilon = DEFAULT_SETTLE_VEL_EPSILON,
    max_duration_ms = DEFAULT_CRITICALLY_DAMPED_MAX_DURATION_MS
}: CriticallyDampedSpringOptions): SampledSpringTrack {
    const x0 = from - to
    const abs_x0 = Math.abs(x0)
    const moving_toward_target = velocity * x0 < 0
    const omega =
        moving_toward_target && abs_x0 > 1
            ? Math.min(max_omega, Math.max(base_omega, Math.abs(velocity) / abs_x0))
            : base_omega
    const max_v = abs_x0 * omega
    const v0 = moving_toward_target
        ? Math.max(-max_v, Math.min(max_v, velocity))
        : Math.max(-max_opposing_velocity, Math.min(max_opposing_velocity, velocity))
    const c2 = v0 + omega * x0

    const samples: SpringState[] = [{ value: from, velocity: v0 }]
    let elapsed_ms = SPRING_SAMPLE_DT_MS
    while (elapsed_ms <= max_duration_ms) {
        const t = elapsed_ms / 1000
        const decay = Math.exp(-omega * t)
        const offset = (x0 + c2 * t) * decay
        const vel = (v0 - omega * c2 * t) * decay
        if (Math.abs(offset) < pos_epsilon && Math.abs(vel) < vel_epsilon) {
            samples.push({ value: to, velocity: 0 })
            break
        }
        samples.push({ value: clamp_value(to + offset, min, max), velocity: vel })
        elapsed_ms += SPRING_SAMPLE_DT_MS
    }

    if (samples[samples.length - 1].value !== to) {
        samples.push({ value: to, velocity: 0 })
    }

    return {
        samples,
        duration_ms: Math.max(SPRING_SAMPLE_DT_MS, (samples.length - 1) * SPRING_SAMPLE_DT_MS),
        target: to
    }
}

/**
 * Evaluates a sampled spring track at `elapsed_ms` via linear interpolation between 120Hz samples.
 */
export function evaluate_spring_track(track: SampledSpringTrack, elapsed_ms: number): SpringState {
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

/**
 * Plays a pre-sampled spring track across one or more DOM targets on the compositor thread via WAAPI.
 *
 * Returns `null` when `targets` is empty or WAAPI is unavailable—without invoking `on_finish`.
 */
export function play_spring_track({
    track,
    targets,
    keep_final = false,
    on_finish
}: PlaySpringTrackOptions): SpringAnimationHandle | null {
    if (targets.length === 0 || targets.some((target) => typeof target.element.animate !== "function")) {
        return null
    }

    const start_time_ms = performance.now()
    const animations: Animation[] = []
    for (const target of targets) {
        const keyframes = track.samples.map((sample) => target.format_keyframe(sample))
        animations.push(
            target.element.animate(keyframes, {
                duration: track.duration_ms,
                easing: "linear",
                fill: "forwards"
            })
        )
    }

    const primary_anim = animations[0]
    let is_cancelled = false

    const cancel = () => {
        if (is_cancelled) return
        is_cancelled = true
        for (const anim of animations) {
            anim.onfinish = null
            anim.cancel()
        }
    }

    const get_elapsed_ms = (): number => {
        const anim_time = primary_anim.currentTime
        if (typeof anim_time === "number" && Number.isFinite(anim_time)) {
            return Math.max(0, Math.min(track.duration_ms, anim_time))
        }
        return Math.max(0, Math.min(track.duration_ms, performance.now() - start_time_ms))
    }

    const evaluate = (elapsed_ms?: number): SpringState => {
        return evaluate_spring_track(track, elapsed_ms ?? get_elapsed_ms())
    }

    primary_anim.onfinish = () => {
        if (is_cancelled) return
        on_finish?.()
        if (!keep_final) {
            cancel()
        }
    }

    return {
        track,
        duration_ms: track.duration_ms,
        get_elapsed_ms,
        evaluate,
        cancel
    }
}

/**
 * Samples and plays a 1D spring animation across one or more DOM targets via WAAPI.
 *
 * Uses general `stiffness`/`damping` spring dynamics when `stiffness` and `damping` are provided;
 * otherwise uses adaptive zero-overshoot critically damped gesture-release dynamics.
 *
 * Returns `null` when already settled, when `targets` is empty, or when WAAPI is unavailable—without
 * invoking `on_finish`—so callers can settle synchronously without callback reentrancy hazards.
 */
export function run_spring_animation(options: RunSpringAnimationOptions): SpringAnimationHandle | null {
    const { targets, keep_final, on_finish } = options
    if (targets.length === 0 || targets.some((target) => typeof target.element.animate !== "function")) {
        return null
    }

    const pos_epsilon = options.pos_epsilon ?? DEFAULT_SETTLE_POS_EPSILON
    const vel_epsilon = options.vel_epsilon ?? DEFAULT_SETTLE_VEL_EPSILON
    const velocity = options.velocity ?? 0

    let track: SampledSpringTrack
    if (options.stiffness !== undefined && options.damping !== undefined) {
        if (is_spring_settled(options.from, velocity, options.to, pos_epsilon, vel_epsilon)) {
            return null
        }
        track = sample_spring(options)
    } else {
        if (Math.abs(options.from - options.to) < pos_epsilon) {
            return null
        }
        track = sample_critically_damped_spring(options)
    }

    return play_spring_track({ track, targets, keep_final, on_finish })
}

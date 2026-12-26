import { sample_spring } from "@/infra"
import type { SampleSpringOptions, SpringPhysics, SpringState } from "@/infra"

export type ButtonEffectCleanup = () => void
export type ButtonEffectResult = Animation | Animation[] | ButtonEffectCleanup | void
export type ButtonEffect = (element: HTMLElement) => ButtonEffectResult

export type ButtonEffectHandle = {
    is_running: () => boolean
    cancel: () => void
}

const REDUCED_MOTION_QUERY =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null

const NUDGE_PHYSICS: SpringPhysics = {
    stiffness: 380,
    damping: 22,
    pos_epsilon: 0.004,
    vel_epsilon: 0.04
}
const NUDGE_UNIT_IMPULSE_VELOCITY = 31.1

const SHAKE_PHYSICS: SpringPhysics = {
    stiffness: 950,
    damping: 16,
    pos_epsilon: 0.004,
    vel_epsilon: 0.04
}
const SHAKE_UNIT_IMPULSE_VELOCITY = 42.4

function prefers_reduced_motion(): boolean {
    return REDUCED_MOTION_QUERY?.matches ?? false
}

function is_animation_running(animation: Animation): boolean {
    return animation.playState === "running" || animation.pending
}

function play_spring_effect(
    element: HTMLElement,
    options: SampleSpringOptions,
    format_keyframe: (sample: SpringState) => Keyframe
): Animation | undefined {
    if (typeof element.animate !== "function") return
    const track = sample_spring(options)
    const keyframes = track.samples.map(format_keyframe)
    return element.animate(keyframes, {
        duration: track.duration_ms,
        easing: "linear"
    })
}

/**
 * Runs a discrete button content effect with reduced-motion gating and returns a lifecycle handle.
 */
export function run_button_effect(
    element: HTMLElement,
    effect: ButtonEffect,
    on_finish?: () => void
): ButtonEffectHandle | null {
    if (prefers_reduced_motion()) return null

    const result = effect(element)
    if (!result) return null

    if (typeof result === "function") {
        let is_cancelled = false
        return {
            is_running: () => false,
            cancel: () => {
                if (is_cancelled) return
                is_cancelled = true
                result()
            }
        }
    }

    const animations = Array.isArray(result) ? result : [result]
    if (animations.length === 0) return null

    let is_cancelled = false
    let did_finish = false

    const handle_animation_finish = () => {
        if (is_cancelled || did_finish) return
        if (animations.some(is_animation_running)) return
        did_finish = true
        on_finish?.()
    }

    for (const animation of animations) {
        animation.addEventListener("finish", handle_animation_finish, { once: true })
    }

    return {
        is_running: () => !is_cancelled && animations.some(is_animation_running),
        cancel: () => {
            if (is_cancelled) return
            is_cancelled = true
            for (const animation of animations) {
                animation.removeEventListener("finish", handle_animation_finish)
                animation.cancel()
            }
        }
    }
}

/**
 * Rotates button content by `degrees` (e.g. `-360` for rewind, `360` for forward).
 */
function spin(degrees = 360, duration = 420): ButtonEffect {
    return (element) => {
        if (typeof element.animate !== "function") return
        return element.animate([{ transform: "rotate(0deg)" }, { transform: `rotate(${degrees}deg)` }], {
            duration,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)"
        })
    }
}

/**
 * Bounces button content `count` times with naturally decaying amplitude.
 */
function bounce(count = 2, peak_scale = 1.18): ButtonEffect {
    const safe_count = Math.max(1, Math.round(count))
    return (element) => {
        if (typeof element.animate !== "function") return

        const delta = peak_scale - 1
        const keyframes: Keyframe[] = [{ transform: "scale(1)" }]
        for (let step = 0; step < safe_count; step += 1) {
            const decay = Math.pow(0.58, step)
            const up = (1 + delta * decay).toFixed(4)
            const down = (1 - delta * 0.32 * decay).toFixed(4)
            keyframes.push({ transform: `scale(${up})` })
            keyframes.push({ transform: `scale(${down})` })
        }
        keyframes.push({ transform: "scale(1)" })

        return element.animate(keyframes, {
            duration: 180 * safe_count + 80,
            easing: "ease-in-out"
        })
    }
}

/**
 * Gives button content a directional spring impulse toward `(x, y)` px and settles back to rest.
 */
function nudge(x: number, y: number): ButtonEffect {
    return (element) =>
        play_spring_effect(
            element,
            {
                from: 0,
                to: 0,
                velocity: NUDGE_UNIT_IMPULSE_VELOCITY,
                ...NUDGE_PHYSICS,
                max_duration_ms: 800
            },
            ({ value }) => ({
                transform: `translate3d(${(x * value).toFixed(2)}px, ${(y * value).toFixed(2)}px, 0)`
            })
        )
}

/**
 * Shakes button content horizontally with a lightly damped spring oscillation.
 */
function shake(distance = 5): ButtonEffect {
    return (element) =>
        play_spring_effect(
            element,
            {
                from: 0,
                to: 0,
                velocity: SHAKE_UNIT_IMPULSE_VELOCITY,
                ...SHAKE_PHYSICS,
                max_duration_ms: 900
            },
            ({ value }) => ({
                transform: `translate3d(${(distance * value).toFixed(2)}px, 0, 0)`
            })
        )
}

export const button_effects = {
    spin,
    bounce,
    nudge,
    shake
} as const

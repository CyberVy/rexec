"use client"

import { is_ios_device, vibrate } from "@/infra"
import type { ReactNode } from "react"

export type HapticContainerProps = {
    children: ReactNode
    disabled?: boolean
}

const IS_IOS_DEVICE = typeof window !== "undefined" && is_ios_device()

function attach_switch_attribute(node: HTMLInputElement | null) {
    if (!node) return
    node.setAttribute("switch", "")
}

/**
 * Fallback haptic feedback for non-iOS devices on controls that manage their own native <label>
 * (e.g., Switch) so UI layers never call vibrate() directly.
 */
export function trigger_non_ios_haptic() {
    if (IS_IOS_DEVICE) return
    vibrate()
}

/**
 * Click-triggered haptic wrapper.
 *
 * iOS Safari / WebKit constraints:
 * - Haptics fire only via native `<label>` activation of `<input switch>` on the synthesized
 *   `click` event, which arrives asynchronously (~50ms after `pointerup`/`touchend`) and is
 *   not synthesized for long-press, multi-touch, or drag/pointer-capture gestures.
 * - Between `pointerdown`/`touchstart` and `click`, revealing hidden interactive DOM
 *   (`display: none` -> visible, triggering WebKit's `ContentChangeObserver`), changing scroll
 *   position (`window.scrollTo`), or mutating `disabled`, `pointer-events`, or target visibility
 *   can cause WebKit to cancel the synthesized `click` and skip haptics. Pure visual press
 *   feedback (`transform`, color) is safe.
 * - Because the wrapper uses `display: contents`, at least one descendant inside `children`
 *   must accept pointer hits (not `pointer-events: none`) to route `click` through `<label>`.
 * - Only use on click-driven controls that commit state/navigation side effects in `onClick`.
 */
function HapticContainer({ children, disabled }: HapticContainerProps) {
    if (IS_IOS_DEVICE) {
        return (
            <label className="contents">
                <input
                    disabled={disabled}
                    onClick={(event) => event.stopPropagation()}
                    onTouchStart={(event) => event.stopPropagation()}
                    onTouchMove={(event) => event.stopPropagation()}
                    onTouchCancel={(event) => event.stopPropagation()}
                    onTouchEnd={(event) => event.stopPropagation()}
                    onTouchCancelCapture={(event) => event.stopPropagation()}
                    onTouchEndCapture={(event) => event.stopPropagation()}
                    onTouchMoveCapture={(event) => event.stopPropagation()}
                    onTouchStartCapture={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onPointerMove={(event) => event.stopPropagation()}
                    onPointerCancel={(event) => event.stopPropagation()}
                    onPointerEnter={(event) => event.stopPropagation()}
                    onPointerLeave={(event) => event.stopPropagation()}
                    onPointerCancelCapture={(event) => event.stopPropagation()}
                    onPointerDownCapture={(event) => event.stopPropagation()}
                    onPointerMoveCapture={(event) => event.stopPropagation()}
                    onPointerOut={(event) => event.stopPropagation()}
                    onPointerOutCapture={(event) => event.stopPropagation()}
                    onPointerOver={(event) => event.stopPropagation()}
                    onPointerOverCapture={(event) => event.stopPropagation()}
                    onPointerUp={(event) => event.stopPropagation()}
                    onPointerUpCapture={(event) => event.stopPropagation()}
                    ref={attach_switch_attribute}
                    type="checkbox"
                    className="hidden"
                />
                {children}
            </label>
        )
    }

    return (
        <span
            className="contents"
            onClickCapture={() => {
                if (disabled) return
                vibrate()
            }}
        >
            {children}
        </span>
    )
}

export { HapticContainer }

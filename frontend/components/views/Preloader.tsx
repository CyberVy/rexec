"use client"

import { join_classes } from "../utils"

import type { CSSProperties, Ref } from "react"

export type PreloaderProps = {
    size?: number
    stroke_width?: number
    aria_label?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

const TRACK_COLOR = "color-mix(in srgb, currentColor 20%, transparent)"

/** Ring spinner. Omitted size stays size-8. A numeric size is CSS pixels. One quarter of the ring is solid and the rest is 20% of the current color. The spin animates transform only. */
function Preloader({ size, stroke_width, aria_label = "Loading", className, ref }: PreloaderProps) {
    const ring_stroke_width = stroke_width ?? 2.5
    const ring_style: CSSProperties = {
        borderWidth: ring_stroke_width,
        borderStyle: "solid",
        borderColor: TRACK_COLOR,
        borderTopColor: "currentColor"
    }

    return (
        <div
            ref={ref}
            role="status"
            aria-label={aria_label}
            style={size == null ? undefined : { width: size, height: size }}
            className={join_classes(
                "inline-flex shrink-0 items-center justify-center",
                size == null && "size-8",
                className
            )}
        >
            <div aria-hidden="true" className="size-full rounded-full animate-spin" style={ring_style} />
        </div>
    )
}

export { Preloader }

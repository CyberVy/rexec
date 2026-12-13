"use client"

import { join_classes } from "../utils"

import type { Ref } from "react"

export type SkeletonShape = "rect" | "pill" | "circle"

export type SkeletonProps = {
    shape?: SkeletonShape
    className?: string
    ref?: Ref<HTMLDivElement>
}

const SHAPE_CLASS: Record<SkeletonShape, string> = {
    rect: "rounded-lg",
    pill: "rounded-full",
    circle: "rounded-full"
}

/** Placeholder block. Shape sets the radius; className sets the size. The pulse animates opacity only. */
function Skeleton({ shape = "rect", className, ref }: SkeletonProps) {
    return (
        <div
            ref={ref}
            aria-hidden="true"
            className={join_classes(
                "pointer-events-none animate-pulse bg-ui-fill-strong",
                SHAPE_CLASS[shape],
                className
            )}
        />
    )
}

export { Skeleton }

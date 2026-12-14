"use client"

import { useState } from "react"
import { X } from "lucide-react"
import { Pager } from "../containers/Pager"
import { Button } from "../controls/Button"
import { join_classes } from "../utils"
import { Image } from "../views/Image"
import { Text } from "../views/Text"
import { FullscreenSheet } from "./FullscreenSheet"

import type { Ref } from "react"

export type PhotoBrowserItem = {
    key: string
    src: string
    alt?: string
}

export type PhotoBrowserProps = {
    open: boolean
    on_close?: () => void
    items: readonly PhotoBrowserItem[]
    index?: number
    default_index?: number
    on_index_change?: (index: number) => void
    className?: string
    z_index?: number
    ref?: Ref<HTMLDivElement>
}

function clamp_index(index: number, count: number): number {
    if (count <= 0) return 0
    if (!Number.isFinite(index)) return 0
    return Math.min(count - 1, Math.max(0, Math.round(index)))
}

/**
 * Full-screen photos. Swipe moves between items. Closing leaves the caller's index alone.
 * One item hides the pager dots. The count in the header stays.
 */
function PhotoBrowser({
    open,
    on_close,
    items,
    index,
    default_index = 0,
    on_index_change,
    className,
    z_index,
    ref
}: PhotoBrowserProps) {
    const count = items.length
    const is_controlled = index !== undefined
    const [internal_index, set_internal_index] = useState(() => clamp_index(default_index, count))
    const current_index = clamp_index(is_controlled ? index : internal_index, count)
    const counter = count === 0 ? "0 / 0" : `${current_index + 1} / ${count}`

    return (
        <FullscreenSheet
            ref={ref}
            open={open}
            on_close={on_close}
            swipe_to_close={false}
            z_index={z_index}
            className={join_classes("flex flex-col", className)}
        >
            <div className="grid shrink-0 grid-cols-[2rem_1fr_2rem] items-center gap-3 px-3 pt-[calc(0.75rem+var(--ui-top-clearance))] pb-3">
                <Button variant="ghost" size="icon" shape="pill" aria-label="Close" onClick={on_close}>
                    <X size={16} aria-hidden="true" />
                </Button>
                <Text variant="callout" align="center" mono>
                    {counter}
                </Text>
                <span aria-hidden="true" />
            </div>
            <div className="min-h-0 flex-1">
                <Pager
                    index={current_index}
                    on_change={(next) => {
                        if (!is_controlled) set_internal_index(next)
                        on_index_change?.(next)
                    }}
                    className="h-full pb-ui-safe-bottom"
                >
                    {items.map((item) => (
                        <PhotoPage key={item.key} item={item} />
                    ))}
                </Pager>
            </div>
        </FullscreenSheet>
    )
}

function PhotoPage({ item }: { item: PhotoBrowserItem }) {
    return (
        <div className="flex h-full min-h-0 items-center justify-center px-6">
            <Image
                src={item.src}
                alt={item.alt ?? ""}
                draggable={false}
                className="max-h-full max-w-full object-contain"
            />
        </div>
    )
}

export { PhotoBrowser }

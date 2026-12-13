"use client"

import { join_classes } from "../utils"
import { Text } from "./Text"

import type { ReactNode, Ref } from "react"

export type TimelineItem = {
    key: string
    title: ReactNode
    time?: ReactNode
    subtitle?: ReactNode
    content?: ReactNode
}

export type TimelineProps = {
    items: TimelineItem[]
    className?: string
    ref?: Ref<HTMLOListElement>
}

/** Vertical trail. Time and title share one row; the axis sits on the left. */
function Timeline({ items, className, ref }: TimelineProps) {
    const last_index = items.length - 1

    return (
        <ol ref={ref} className={join_classes("flex w-full min-w-0 flex-col", className)}>
            {items.map((item, index) => (
                <li key={item.key} className="grid grid-cols-[0.625rem_minmax(0,1fr)] gap-x-3">
                    <div className="relative flex justify-center">
                        {index < last_index && (
                            <span aria-hidden="true" className="absolute top-[9px] -bottom-[9px] w-px bg-ui-border" />
                        )}
                        <span
                            aria-hidden="true"
                            className="relative z-10 mt-[5px] size-2 shrink-0 rounded-full bg-ui-label"
                        />
                    </div>
                    <div className={join_classes("min-w-0", index < last_index && "pb-5")}>
                        <div className="flex items-center justify-between gap-3">
                            <Text as="div" variant="body" weight="medium" className="min-w-0">
                                {item.title}
                            </Text>
                            {item.time != null && (
                                <Text as="div" variant="caption" tone="secondary" mono className="shrink-0">
                                    {item.time}
                                </Text>
                            )}
                        </div>
                        {item.subtitle != null && (
                            <Text as="div" variant="caption" tone="secondary" className="mt-0.5">
                                {item.subtitle}
                            </Text>
                        )}
                        {item.content != null && (
                            <Text as="div" variant="caption" tone="tertiary" className="mt-1">
                                {item.content}
                            </Text>
                        )}
                    </div>
                </li>
            ))}
        </ol>
    )
}

export { Timeline }

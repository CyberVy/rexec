"use client"

import { ChevronRight } from "lucide-react"
import { join_classes } from "../utils"
import { Text } from "./Text"

import type { ReactNode, Ref } from "react"

export type BreadcrumbItem = {
    key: string
    label: ReactNode
    on_click?: () => void
}

export type BreadcrumbsProps = {
    items: readonly BreadcrumbItem[]
    className?: string
    ref?: Ref<HTMLElement>
}

/** Page trail. Every item except the last is a button; the last item is the current page. */
function Breadcrumbs({ items, className, ref }: BreadcrumbsProps) {
    const last_index = items.length - 1

    return (
        <nav ref={ref} aria-label="Breadcrumb" className={join_classes("min-w-0", className)}>
            <ol className="flex min-w-0 flex-wrap items-center gap-1">
                {items.map((item, index) => {
                    const is_current = index === last_index
                    return (
                        <li key={item.key} className="flex min-w-0 items-center gap-1">
                            {index > 0 && (
                                <ChevronRight
                                    size={14}
                                    className="shrink-0 text-ui-label-tertiary"
                                    aria-hidden="true"
                                />
                            )}
                            {is_current ? (
                                <Text variant="callout" weight="semibold" className="px-1 py-0.5" aria-current="page">
                                    {item.label}
                                </Text>
                            ) : (
                                <button
                                    type="button"
                                    onClick={item.on_click}
                                    className="inline-flex min-w-0 cursor-pointer items-center rounded-md px-1 py-0.5 text-ui-label-secondary transition-colors hover:text-ui-label focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)]"
                                >
                                    <Text variant="callout" tone="inherit">
                                        {item.label}
                                    </Text>
                                </button>
                            )}
                        </li>
                    )
                })}
            </ol>
        </nav>
    )
}

export { Breadcrumbs }

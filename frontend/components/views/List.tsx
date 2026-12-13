"use client"

import { join_classes } from "../utils"
import { Text } from "./Text"

import type { ReactNode, Ref } from "react"

export type ListProps = {
    header?: ReactNode
    footer?: ReactNode
    inset?: boolean
    surface_class_name?: string
    children?: ReactNode
    className?: string
    ref?: Ref<HTMLDivElement>
}

/** Grouped surface for arbitrary rows. Inset draws one rounded container; children are not cloned. */
function List({ header, footer, inset = true, surface_class_name, children, className, ref }: ListProps) {
    const surface_class = !inset
        ? false
        : surface_class_name === undefined
          ? "overflow-hidden rounded-2xl border border-ui-border bg-background"
          : join_classes("overflow-hidden", surface_class_name)

    return (
        <div ref={ref} className={join_classes("flex w-full min-w-0 flex-col", className)}>
            {typeof header === "string" ? (
                <Text
                    as="div"
                    variant="caption"
                    weight="semibold"
                    tone="secondary"
                    className="px-3 pb-1.5 uppercase tracking-wider"
                >
                    {header}
                </Text>
            ) : (
                header
            )}
            <div
                className={join_classes(
                    "flex flex-col *:rounded-none [&>*:not(:first-of-type)]:border-t [&>*:not(:first-of-type)]:border-ui-separator",
                    surface_class
                )}
            >
                {children}
            </div>
            {footer != null && (
                <Text as="div" variant="footnote" tone="secondary" className="px-3 pt-1.5">
                    {footer}
                </Text>
            )}
        </div>
    )
}

export { List }

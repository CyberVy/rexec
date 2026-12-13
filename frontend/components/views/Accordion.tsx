"use client"

import { useId, useLayoutEffect, useRef, useState } from "react"
import { ChevronDown } from "lucide-react"
import { join_classes } from "../utils"
import { Text } from "./Text"

import type { CSSProperties, ReactNode, Ref } from "react"

export type AccordionItem = {
    key: string
    title: ReactNode
    content: ReactNode
    disabled?: boolean
}

export type AccordionProps = {
    items: AccordionItem[]
    expanded?: string | string[]
    default_expanded?: string | string[]
    multiple?: boolean
    on_change?: (expanded: string | string[]) => void
    className?: string
    ref?: Ref<HTMLDivElement>
}

function accordion_open_keys(value: string | string[] | undefined, multiple: boolean): string[] {
    if (value == null || value === "") return []
    const keys = typeof value === "string" ? [value] : value.filter((key) => key !== "")
    return multiple ? keys : keys.slice(0, 1)
}

type AccordionPanelProps = {
    open: boolean
    panel_id: string
    labelled_by: string
    children: ReactNode
}

/** Click-triggered height transition. Measurement stays here so demos never read scrollHeight. */
function AccordionPanel({ open, panel_id, labelled_by, children }: AccordionPanelProps) {
    const inner_ref = useRef<HTMLDivElement>(null)
    const [content_height, set_content_height] = useState(0)

    useLayoutEffect(() => {
        const node = inner_ref.current
        if (!node) return

        const measure = () => {
            set_content_height(node.scrollHeight)
        }
        measure()

        const observer = new ResizeObserver(measure)
        observer.observe(node)
        return () => observer.disconnect()
    }, [])

    const panel_style: CSSProperties = {
        height: open ? content_height : 0,
        transition: "height 200ms ease-out"
    }

    return (
        <div
            id={panel_id}
            role="region"
            aria-labelledby={labelled_by}
            inert={open ? undefined : true}
            style={panel_style}
            className="overflow-hidden"
        >
            <div ref={inner_ref} className="px-4 pb-3 text-sm text-ui-label-secondary">
                {children}
            </div>
        </div>
    )
}

/**
 * Disclosure stack. Without multiple, expanded is one key or "". With multiple, expanded is a key array.
 * Passing expanded makes the accordion controlled.
 */
function Accordion({ items, expanded, default_expanded, multiple = false, on_change, className, ref }: AccordionProps) {
    const base_id = useId()
    const is_controlled = expanded !== undefined
    const [stored_keys, set_stored_keys] = useState(() => accordion_open_keys(default_expanded, multiple))
    const open_keys = is_controlled ? accordion_open_keys(expanded, multiple) : stored_keys
    const visible_keys = multiple ? open_keys : open_keys.slice(0, 1)

    const toggle_item = (item: AccordionItem) => {
        if (item.disabled) return
        const is_open = visible_keys.includes(item.key)
        const next_keys = multiple
            ? is_open
                ? visible_keys.filter((key) => key !== item.key)
                : [...visible_keys, item.key]
            : is_open
              ? []
              : [item.key]
        if (!is_controlled) set_stored_keys(next_keys)
        on_change?.(multiple ? next_keys : (next_keys[0] ?? ""))
    }

    return (
        <div
            ref={ref}
            className={join_classes(
                "w-full overflow-hidden rounded-2xl border border-ui-border bg-background",
                className
            )}
        >
            {items.map((item, index) => {
                const is_open = visible_keys.includes(item.key)
                const trigger_id = `${base_id}-trigger-${item.key}`
                const panel_id = `${base_id}-panel-${item.key}`
                return (
                    <div key={item.key} className={index > 0 ? "border-t border-ui-separator" : undefined}>
                        <button
                            type="button"
                            id={trigger_id}
                            aria-expanded={is_open}
                            aria-controls={panel_id}
                            disabled={item.disabled}
                            onClick={() => toggle_item(item)}
                            className={join_classes(
                                "flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors",
                                "hover:bg-ui-fill-subtle focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)]",
                                "disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                            )}
                        >
                            <Text as="span" variant="body" weight="medium" className="min-w-0">
                                {item.title}
                            </Text>
                            <ChevronDown
                                size={16}
                                aria-hidden="true"
                                className={join_classes(
                                    "shrink-0 text-ui-label-secondary transition-transform duration-200",
                                    is_open && "rotate-180"
                                )}
                            />
                        </button>
                        <AccordionPanel open={is_open} panel_id={panel_id} labelled_by={trigger_id}>
                            {item.content}
                        </AccordionPanel>
                    </div>
                )
            })}
        </div>
    )
}

export { Accordion }

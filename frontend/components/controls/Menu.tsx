"use client"

import { useCallback, useState } from "react"
import { HapticContainer } from "../feedback/HapticContainer"
import { join_classes } from "../utils"
import { Text } from "../views/Text"

import type { CSSProperties, ReactNode, Ref } from "react"
import type { UIKitSymbolSpec } from "@/infra"

const DEFAULT_ACCENT_COLOR = "var(--ui-accent)"

export type MenuItem = {
    key: string
    label: ReactNode
    /** Plain-text label override used by iOS native menus */
    native_label?: string
    description?: ReactNode
    /** Plain-text subtitle override used by iOS native menus */
    native_description?: string
    icon?: ReactNode
    /** SF Symbol name or configuration used by iOS native menus */
    native_icon?: UIKitSymbolSpec
    badge?: ReactNode
    trailing?: ReactNode
    disabled?: boolean
    tone?: "default" | "destructive"
    on_click?: () => void
}

export type MenuSection = {
    key?: string
    title?: ReactNode
    /** Plain-text section title override used by iOS native menus */
    native_title?: string
    caption?: ReactNode
    items: MenuItem[]
}

export type MenuProps = {
    sections: MenuSection[]
    selected_key?: string
    default_selected_key?: string
    on_select?: (key: string, item: MenuItem) => void
    header?: ReactNode
    footer?: ReactNode
    enable_haptic?: boolean
    accent_color?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

function Menu({
    sections,
    selected_key,
    default_selected_key,
    on_select,
    header,
    footer,
    enable_haptic = true,
    accent_color = DEFAULT_ACCENT_COLOR,
    className,
    ref
}: MenuProps) {
    const [inner_selected_key, set_inner_selected_key] = useState(default_selected_key)
    const current_selected_key = selected_key ?? inner_selected_key

    const handle_select = useCallback(
        (item: MenuItem) => {
            if (item.disabled) {
                return
            }
            if (selected_key === undefined) {
                set_inner_selected_key(item.key)
            }
            on_select?.(item.key, item)
            item.on_click?.()
        },
        [on_select, selected_key]
    )

    return (
        <div
            ref={ref}
            style={
                {
                    "--menu-accent-color": accent_color,
                    "--menu-accent-soft-color": `color-mix(in srgb, ${accent_color} 18%, transparent)`
                } as CSSProperties
            }
            className={join_classes(
                "rounded-2xl border border-ui-border bg-ui-surface-elevated p-1 text-ui-label shadow-ui-elevated backdrop-blur-xl",
                className
            )}
        >
            {header && <div className="px-2.5 pb-1.5 pt-1">{header}</div>}

            <div className="flex flex-col gap-0.5">
                {sections.map((section, section_index) => (
                    <section
                        key={section.key || `${section_index}`}
                        className={join_classes(
                            "flex flex-col gap-0.5",
                            section_index > 0 && "pt-1 mt-0.5 border-t border-ui-separator"
                        )}
                    >
                        {(section.title || section.caption) && (
                            <div className="flex flex-col gap-0.5 px-2.5 py-1">
                                {typeof section.title === "string" ? (
                                    <Text variant="overline" tone="tertiary" truncate>
                                        {section.title}
                                    </Text>
                                ) : (
                                    section.title
                                )}
                                {typeof section.caption === "string" ? (
                                    <Text variant="footnote" tone="secondary">
                                        {section.caption}
                                    </Text>
                                ) : (
                                    section.caption
                                )}
                            </div>
                        )}

                        <div className="flex flex-col gap-0.5">
                            {section.items.map((item) => {
                                const is_selected = item.key === current_selected_key
                                const is_destructive = item.tone === "destructive"

                                const item_content = (
                                    <span className="flex w-full items-center gap-2.5">
                                        {item.icon && (
                                            <span
                                                aria-hidden="true"
                                                className={join_classes(
                                                    "flex shrink-0 items-center justify-center transition-colors duration-150",
                                                    is_selected
                                                        ? "text-(--menu-accent-color)"
                                                        : "text-ui-label-secondary group-hover:text-ui-label",
                                                    is_destructive &&
                                                        !is_selected &&
                                                        "text-ui-destructive group-hover:text-ui-destructive-hover"
                                                )}
                                            >
                                                {item.icon}
                                            </span>
                                        )}

                                        <span className="flex min-w-0 flex-1 flex-col">
                                            {typeof item.label === "string" ? (
                                                <Text variant="callout" tone="inherit" truncate>
                                                    {item.label}
                                                </Text>
                                            ) : (
                                                item.label
                                            )}
                                            {typeof item.description === "string" ? (
                                                <Text variant="footnote" tone="secondary" truncate>
                                                    {item.description}
                                                </Text>
                                            ) : (
                                                item.description
                                            )}
                                        </span>

                                        {(item.badge || item.trailing) && (
                                            <span className="ml-2 flex shrink-0 items-center gap-1.5">
                                                {item.badge}
                                                {item.trailing && (
                                                    <span className="transition-transform duration-150 group-hover:translate-x-0.5">
                                                        {item.trailing}
                                                    </span>
                                                )}
                                            </span>
                                        )}
                                    </span>
                                )

                                return (
                                    <button
                                        key={item.key}
                                        type="button"
                                        disabled={item.disabled}
                                        aria-current={is_selected ? "page" : undefined}
                                        onClick={() => handle_select(item)}
                                        className={join_classes(
                                            "group relative flex w-full items-center rounded-lg px-2.5 py-1.5 text-left transition-colors duration-150 ease-out",
                                            item.disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer",
                                            is_selected
                                                ? "bg-(--menu-accent-soft-color) text-(--menu-accent-color)"
                                                : "hover:bg-ui-fill-subtle active:bg-ui-fill-active active:scale-[0.985]",
                                            is_destructive && !is_selected && "text-ui-destructive"
                                        )}
                                    >
                                        {enable_haptic ? (
                                            <HapticContainer disabled={item.disabled}>{item_content}</HapticContainer>
                                        ) : (
                                            item_content
                                        )}
                                    </button>
                                )
                            })}
                        </div>
                    </section>
                ))}
            </div>

            {footer && <div className="border-t border-ui-separator px-2.5 pt-1.5 pb-1">{footer}</div>}
        </div>
    )
}

Menu.displayName = "Menu"

export { Menu }

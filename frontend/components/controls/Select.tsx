"use client"

import { useCallback, useRef, useState } from "react"
import { ios_uikit } from "@/infra"
import { Popover } from "../presentation/Popover"
import { join_classes } from "../utils"
import { Text } from "../views/Text"
import { Button } from "./Button"
import { Menu } from "./Menu"

import type { ReactNode, Ref } from "react"
import type { UIKitSymbolSpec } from "@/infra"
import type { MenuItem } from "./Menu"

export type SelectOption<T extends string = string> = {
    value: T
    label: ReactNode
    /** Plain-text label override used by iOS native popover menu */
    native_label?: string
    description?: ReactNode
    /** Plain-text subtitle override used by iOS native popover menu */
    native_description?: string
    icon?: ReactNode
    /** SF Symbol name or configuration used by iOS native popover menu */
    native_icon?: UIKitSymbolSpec
    disabled?: boolean
}

export type SelectProps<T extends string = string> = {
    options: SelectOption<T>[]
    value?: T
    default_value?: T
    on_change?: (value: T, option: SelectOption<T>) => void
    placeholder?: ReactNode
    indicator?: ReactNode
    selected_indicator?: ReactNode
    disabled?: boolean
    /** Whether to use native iOS popover menu when available (defaults to true) */
    native?: boolean
    align?: "left" | "right"
    placement?: "bottom" | "top"
    menu_class_name?: string
    trigger_class_name?: string
    className?: string
    aria_label?: string
    ref?: Ref<HTMLDivElement>
}

const PANEL_POSITION_CLASS: Record<"bottom" | "top", Record<"left" | "right", string>> = {
    bottom: {
        left: "top-full left-0 mt-1.5 origin-top-left",
        right: "top-full right-0 mt-1.5 origin-top-right"
    },
    top: {
        left: "bottom-full left-0 mb-1.5 origin-bottom-left",
        right: "bottom-full right-0 mb-1.5 origin-bottom-right"
    }
}

function resolve_native_text(override: string | undefined, node: ReactNode): string | null {
    if (override !== undefined) return override
    if (node == null || typeof node === "boolean") return ""
    if (typeof node === "string") return node
    if (typeof node === "number") return String(node)
    return null
}

/**
 * Pull-down option picker composed from Button, Popover, and Menu.
 * Uses native UIKit popover menu on iOS when available and options have plain text labels.
 */
function Select<T extends string = string>({
    options,
    value: controlled_value,
    default_value,
    on_change,
    placeholder,
    indicator,
    selected_indicator,
    disabled = false,
    native = true,
    align = "right",
    placement = "bottom",
    menu_class_name,
    trigger_class_name,
    className,
    aria_label,
    ref
}: SelectProps<T>) {
    const [is_open, set_is_open] = useState(false)
    const [internal_value, set_internal_value] = useState<T | undefined>(default_value)
    const trigger_ref = useRef<HTMLButtonElement | null>(null)
    const current_value = controlled_value !== undefined ? controlled_value : internal_value
    const selected_option = options.find((opt) => opt.value === current_value)

    const handle_select = useCallback(
        (key: string) => {
            const matched = options.find((opt) => opt.value === key)
            if (!matched || matched.disabled) return
            if (controlled_value === undefined) {
                set_internal_value(matched.value)
            }
            on_change?.(matched.value, matched)
            set_is_open(false)
        },
        [controlled_value, on_change, options]
    )

    const native_items =
        native && ios_uikit.modals.supports("menu")
            ? options.map((opt) => {
                  const label = resolve_native_text(opt.native_label, opt.label)
                  const description =
                      opt.description != null || opt.native_description !== undefined
                          ? resolve_native_text(opt.native_description, opt.description)
                          : undefined
                  if (label === null || description === null) return null
                  return {
                      key: opt.value,
                      label,
                      description: description || undefined,
                      icon: opt.native_icon,
                      disabled: opt.disabled,
                      selected: opt.value === current_value
                  }
              })
            : null

    const can_use_native_menu = native_items !== null && native_items.every((item) => item !== null)

    const handle_trigger_click = () => {
        if (disabled) return
        if (can_use_native_menu && trigger_ref.current) {
            const anchor_rect = ios_uikit.measure_rect(trigger_ref.current, "viewport")
            set_is_open(true)
            ios_uikit.modals
                .open("menu", {
                    anchor_rect,
                    props: {
                        selected_key: current_value,
                        sections: [
                            {
                                items: native_items.filter((item) => item !== null)
                            }
                        ]
                    }
                })
                .result.then((result) => {
                    set_is_open(false)
                    if (!result?.cancelled && result?.key) {
                        handle_select(result.key)
                    }
                })
                .catch(() => {
                    set_is_open(false)
                })
            return
        }
        set_is_open((prev) => !prev)
    }

    const menu_items: MenuItem[] = options.map((opt) => ({
        key: opt.value,
        icon: opt.icon,
        native_icon: opt.native_icon,
        label: (
            <Text variant="caption" weight="medium" tone="inherit" truncate>
                {opt.label}
            </Text>
        ),
        description: opt.description ? (
            <Text variant="footnote" tone="secondary" truncate>
                {opt.description}
            </Text>
        ) : undefined,
        trailing: opt.value === current_value ? selected_indicator : undefined,
        disabled: opt.disabled
    }))

    return (
        <Popover
            ref={ref}
            open={!can_use_native_menu && is_open && !disabled}
            on_close={() => set_is_open(false)}
            className={className}
            panel_class_name={PANEL_POSITION_CLASS[placement][align]}
            trigger={
                <Button
                    ref={trigger_ref}
                    variant="secondary"
                    size="auto"
                    disabled={disabled}
                    aria-label={aria_label}
                    aria-haspopup="listbox"
                    aria-expanded={is_open}
                    onClick={handle_trigger_click}
                    className={join_classes("px-2.5 py-1.5 text-xs font-medium", trigger_class_name)}
                >
                    <span className="flex w-full items-center justify-between gap-2">
                        <span className="truncate">{selected_option ? selected_option.label : placeholder}</span>
                        {indicator != null && (
                            <span
                                aria-hidden="true"
                                className={join_classes(
                                    "inline-flex shrink-0 items-center transition-transform duration-200",
                                    is_open && "rotate-180"
                                )}
                            >
                                {indicator}
                            </span>
                        )}
                    </span>
                </Button>
            }
        >
            <Menu
                className={join_classes(
                    "min-w-36 w-max max-h-60 overflow-y-auto overscroll-none no-scrollbar shadow-2xl",
                    menu_class_name
                )}
                accent_color="var(--ui-label-strong)"
                selected_key={current_value}
                on_select={handle_select}
                sections={[{ items: menu_items }]}
            />
        </Popover>
    )
}

export { Select }

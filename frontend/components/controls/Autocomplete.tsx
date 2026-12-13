"use client"

import { useState } from "react"
import { Popover } from "../presentation/Popover"
import { join_classes } from "../utils"
import { Menu } from "./Menu"
import { TextField } from "./TextField"

import type { TextFieldShape } from "./TextField"
import type { ReactNode, Ref } from "react"

export type AutocompleteItem = {
    value: string
    label: ReactNode
    keywords?: string
}

export type AutocompleteProps = {
    options: AutocompleteItem[]
    value?: string
    default_value?: string
    placeholder?: string
    on_change?: (value: string) => void
    on_select?: (item: AutocompleteItem) => void
    shape?: TextFieldShape
    bordered?: boolean
    padded?: boolean
    disabled?: boolean
    input_text_class_name?: string
    input_padding_class_name?: string
    className?: string
    ref?: Ref<HTMLDivElement>
}

function item_search_text(item: AutocompleteItem): string {
    const label_text = typeof item.label === "string" ? item.label : ""
    return [item.value, label_text, item.keywords ?? ""].join("\n").toLowerCase()
}

function matching_items(items: readonly AutocompleteItem[], query: string): AutocompleteItem[] {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return items.filter((item) => item_search_text(item).includes(needle))
}

function Autocomplete({
    options,
    value: controlled_value,
    default_value = "",
    placeholder,
    on_change,
    on_select,
    shape,
    bordered,
    padded,
    disabled,
    input_text_class_name,
    input_padding_class_name,
    className,
    ref
}: AutocompleteProps) {
    const [internal_value, set_internal_value] = useState(
        controlled_value !== undefined ? controlled_value : default_value
    )
    const [prev_controlled_value, set_prev_controlled_value] = useState(controlled_value)
    const [closed_for, set_closed_for] = useState<string | null>(null)

    if (controlled_value !== prev_controlled_value) {
        set_prev_controlled_value(controlled_value)
        if (controlled_value !== undefined) {
            set_internal_value(controlled_value)
        }
    }

    const is_controlled = controlled_value !== undefined
    const current_value = is_controlled ? controlled_value : internal_value
    const matches = matching_items(options, current_value)
    const is_open = current_value.trim().length > 0 && matches.length > 0 && closed_for !== current_value

    const commit = (next_value: string) => {
        if (!is_controlled) set_internal_value(next_value)
        on_change?.(next_value)
    }

    const select_item = (item: AutocompleteItem) => {
        commit(item.value)
        set_closed_for(item.value)
        on_select?.(item)
    }

    return (
        <Popover
            ref={ref}
            open={is_open}
            on_close={() => set_closed_for(current_value)}
            position="bottom-left"
            offset={6}
            className={join_classes("w-full", className)}
            panel_class_name="max-h-64 overflow-y-auto"
            trigger={
                <TextField
                    value={current_value}
                    placeholder={placeholder}
                    show_clear={false}
                    on_change={commit}
                    className="bg-background"
                    shape={shape}
                    bordered={bordered}
                    padded={padded}
                    disabled={disabled}
                    input_text_class_name={input_text_class_name}
                    input_padding_class_name={input_padding_class_name}
                />
            }
        >
            <Menu
                className="min-w-56"
                sections={[
                    {
                        items: matches.map((item) => ({
                            key: item.value,
                            label: item.label
                        }))
                    }
                ]}
                on_select={(key) => {
                    const item = options.find((entry) => entry.value === key)
                    if (item) select_item(item)
                }}
            />
        </Popover>
    )
}

export { Autocomplete }

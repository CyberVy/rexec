"use client"

import { X } from "lucide-react"
import { join_classes } from "../utils"

import type { ReactNode, Ref } from "react"

export type ChipProps = {
    label: ReactNode
    icon?: ReactNode
    on_remove?: () => void
    disabled?: boolean
    className?: string
    ref?: Ref<HTMLSpanElement>
}

/** Single label with an optional icon. The remove button renders only when on_remove is set. */
function Chip({ label, icon, on_remove, disabled = false, className, ref }: ChipProps) {
    const remove_label = typeof label === "string" ? `Remove ${label}` : "Remove"

    return (
        <span
            ref={ref}
            className={join_classes(
                "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-ui-border bg-ui-fill-subtle text-xs font-medium text-ui-label",
                on_remove ? "py-0.5 pr-1 pl-2.5" : "px-2.5",
                disabled && "opacity-45",
                className
            )}
        >
            {icon != null && <span className="inline-flex shrink-0 text-ui-label-secondary">{icon}</span>}
            <span className="min-w-0 truncate">{label}</span>
            {on_remove != null && (
                <button
                    type="button"
                    aria-label={remove_label}
                    disabled={disabled}
                    onClick={(event) => {
                        event.stopPropagation()
                        on_remove()
                    }}
                    className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-ui-label-secondary hover:bg-ui-fill-hover hover:text-ui-label focus-visible:shadow-[0_0_0_3px_var(--ui-focus-ring)] disabled:pointer-events-none"
                >
                    <X size={12} aria-hidden="true" />
                </button>
            )}
        </span>
    )
}

export { Chip }

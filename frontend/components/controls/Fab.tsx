"use client"

import { HapticContainer } from "../feedback/HapticContainer"
import { join_classes } from "../utils"

import type { ReactNode, Ref } from "react"

export type FabProps = {
    icon: ReactNode
    label?: ReactNode
    aria_label?: string
    on_click?: () => void
    className?: string
    ref?: Ref<HTMLButtonElement>
}

function Fab({ icon, label, aria_label, on_click, className, ref }: FabProps) {
    return (
        <button
            ref={ref}
            type="button"
            aria-label={aria_label}
            onClick={on_click}
            className={join_classes(
                "inline-flex cursor-pointer items-center justify-center bg-ui-fill-solid text-ui-label-inverse shadow-ui-elevated transition active:scale-[0.97]",
                label ? "h-12 gap-2 rounded-full px-5" : "size-14 rounded-full",
                className
            )}
        >
            <HapticContainer>
                <span className="inline-flex items-center gap-2">
                    {icon}
                    {label}
                </span>
            </HapticContainer>
        </button>
    )
}

export { Fab }

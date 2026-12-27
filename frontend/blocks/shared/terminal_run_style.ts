import type { CSSProperties } from "react"
import type { TerminalStyledRun } from "@/core/terminal_buffer"

export function build_terminal_run_style(run: TerminalStyledRun): CSSProperties | undefined {
    const style: CSSProperties = {}
    let has_style = false

    if (run.fg) {
        style.color = run.fg
        has_style = true
    }
    if (run.bg) {
        style.backgroundColor = run.bg
        has_style = true
    }
    if (run.bold) {
        style.fontWeight = 600
        has_style = true
    }
    if (run.italic) {
        style.fontStyle = "italic"
        has_style = true
    }
    if (run.dim) {
        style.color = `color-mix(in srgb, ${run.fg ?? "currentColor"} 65%, transparent)`
        has_style = true
    }
    if (run.underline && run.strikethrough) {
        style.textDecoration = "underline line-through"
        has_style = true
    } else if (run.underline) {
        style.textDecoration = "underline"
        has_style = true
    } else if (run.strikethrough) {
        style.textDecoration = "line-through"
        has_style = true
    }

    return has_style ? style : undefined
}

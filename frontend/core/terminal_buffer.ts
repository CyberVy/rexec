import type { IBufferCell, ITheme, Terminal } from "@xterm/xterm"

export const DARK_TERMINAL_THEME: ITheme = {
    background: "#000000",
    foreground: "#eeeeee",
    cursor: "#10b981",
    selectionBackground: "#27272a",
    black: "#18181b",
    red: "#ef4444",
    green: "#10b981",
    yellow: "#f59e0b",
    blue: "#3b82f6",
    magenta: "#ec4899",
    cyan: "#06b6d4",
    white: "#f4f4f5",
    brightBlack: "#71717a",
    brightRed: "#f87171",
    brightGreen: "#34d399",
    brightYellow: "#fbbf24",
    brightBlue: "#60a5fa",
    brightMagenta: "#f472b6",
    brightCyan: "#22d3ee",
    brightWhite: "#ffffff"
}

// Black and white swap roles so programs that print explicit white stay readable on a light background.
export const LIGHT_TERMINAL_THEME: ITheme = {
    ...DARK_TERMINAL_THEME,
    background: "#ffffff",
    foreground: "#000000",
    selectionBackground: "#d4d4d8",
    black: "#f4f4f5",
    white: "#18181b",
    brightBlack: "#a1a1aa",
    brightWhite: "#000000"
}

// Truecolor and 256-color output bypass the palette; darken it when it would vanish on white.
export const LIGHT_MINIMUM_CONTRAST_RATIO = 4.5

export interface TerminalStyledRun {
    text: string
    fg?: string
    bg?: string
    bold?: boolean
    italic?: boolean
    dim?: boolean
    underline?: boolean
    strikethrough?: boolean
    is_cursor?: boolean
}

export interface TerminalStyledLine {
    runs: TerminalStyledRun[]
}

export interface TerminalBufferSnapshot {
    buffer_type: "normal" | "alternate"
    cols: number
    rows: number
    lines: TerminalStyledLine[]
}

interface ExtractSnapshotOptions {
    theme: ITheme
    is_dark: boolean
    unwrap_lines: boolean
    show_cursor?: boolean
}

interface CellStyle {
    key: string
    fg?: string
    bg?: string
    bold: boolean
    italic: boolean
    dim: boolean
    underline: boolean
    strikethrough: boolean
}

export interface TerminalKeyEventLike {
    key: string
    keyCode?: number
    ctrlKey: boolean
    altKey: boolean
    metaKey: boolean
    shiftKey: boolean
    isComposing?: boolean
}

const ANSI_CUBE_STEPS = [0, 95, 135, 175, 215, 255]

function hex_from_rgb(r: number, g: number, b: number): string {
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`
}

function rgb_from_hex(hex: string): [number, number, number] | null {
    const clean = hex.startsWith("#") ? hex.slice(1) : hex
    if (clean.length !== 6) return null
    const value = Number.parseInt(clean, 16)
    if (Number.isNaN(value)) return null
    return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function relative_luminance(r: number, g: number, b: number): number {
    const to_linear = (channel: number) => {
        const s = channel / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * to_linear(r) + 0.7152 * to_linear(g) + 0.0722 * to_linear(b)
}

function contrast_ratio(l1: number, l2: number): number {
    const bright = Math.max(l1, l2)
    const dark = Math.min(l1, l2)
    return (bright + 0.05) / (dark + 0.05)
}

function ensure_light_contrast(hex: string, bg_hex: string): string {
    const fg_rgb = rgb_from_hex(hex)
    const bg_rgb = rgb_from_hex(bg_hex)
    if (!fg_rgb || !bg_rgb) return hex

    const bg_lum = relative_luminance(bg_rgb[0], bg_rgb[1], bg_rgb[2])
    const fg_lum = relative_luminance(fg_rgb[0], fg_rgb[1], fg_rgb[2])
    if (contrast_ratio(fg_lum, bg_lum) >= LIGHT_MINIMUM_CONTRAST_RATIO) return hex

    // Darken bright foreground colors on light backgrounds while preserving hue proportions.
    let low = 0
    let high = 1
    let best: [number, number, number] = [0, 0, 0]
    for (let step = 0; step < 8; step++) {
        const mid = (low + high) / 2
        const r = Math.round(fg_rgb[0] * mid)
        const g = Math.round(fg_rgb[1] * mid)
        const b = Math.round(fg_rgb[2] * mid)
        const lum = relative_luminance(r, g, b)
        if (contrast_ratio(lum, bg_lum) >= LIGHT_MINIMUM_CONTRAST_RATIO) {
            best = [r, g, b]
            low = mid
        } else {
            high = mid
        }
    }
    return hex_from_rgb(best[0], best[1], best[2])
}

function build_palette(theme: ITheme): string[] {
    const palette: string[] = [
        theme.black ?? "#000000",
        theme.red ?? "#ef4444",
        theme.green ?? "#10b981",
        theme.yellow ?? "#f59e0b",
        theme.blue ?? "#3b82f6",
        theme.magenta ?? "#ec4899",
        theme.cyan ?? "#06b6d4",
        theme.white ?? "#f4f4f5",
        theme.brightBlack ?? "#71717a",
        theme.brightRed ?? "#f87171",
        theme.brightGreen ?? "#34d399",
        theme.brightYellow ?? "#fbbf24",
        theme.brightBlue ?? "#60a5fa",
        theme.brightMagenta ?? "#f472b6",
        theme.brightCyan ?? "#22d3ee",
        theme.brightWhite ?? "#ffffff"
    ]

    for (let index = 16; index < 232; index++) {
        const offset = index - 16
        const r = ANSI_CUBE_STEPS[Math.floor(offset / 36)] ?? 0
        const g = ANSI_CUBE_STEPS[Math.floor((offset % 36) / 6)] ?? 0
        const b = ANSI_CUBE_STEPS[offset % 6] ?? 0
        palette.push(hex_from_rgb(r, g, b))
    }

    for (let index = 232; index < 256; index++) {
        const level = 8 + (index - 232) * 10
        palette.push(hex_from_rgb(level, level, level))
    }

    return palette
}

const DARK_PALETTE = build_palette(DARK_TERMINAL_THEME)
const LIGHT_PALETTE = build_palette(LIGHT_TERMINAL_THEME)

function resolve_cell_color(
    is_rgb: boolean,
    is_palette: boolean,
    color_value: number,
    palette: string[]
): string | undefined {
    if (is_rgb) {
        const r = (color_value >> 16) & 0xff
        const g = (color_value >> 8) & 0xff
        const b = color_value & 0xff
        return hex_from_rgb(r, g, b)
    }
    if (is_palette) {
        return palette[color_value]
    }
    return undefined
}

function resolve_cell_style(
    cell: IBufferCell,
    palette: string[],
    theme: ITheme,
    is_dark: boolean,
    contrast_cache: Map<string, string>
): CellStyle {
    const default_fg = theme.foreground ?? (is_dark ? "#eeeeee" : "#000000")
    const default_bg = theme.background ?? (is_dark ? "#000000" : "#ffffff")

    let fg = resolve_cell_color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor(), palette)
    let bg = resolve_cell_color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor(), palette)

    const is_inverse = Boolean(cell.isInverse())
    if (is_inverse) {
        const resolved_fg = fg ?? default_fg
        const resolved_bg = bg ?? default_bg
        fg = resolved_bg
        bg = resolved_fg
    }

    if (!is_dark && fg) {
        const effective_bg = bg ?? default_bg
        const cache_key = `${fg}|${effective_bg}`
        let adjusted = contrast_cache.get(cache_key)
        if (!adjusted) {
            adjusted = ensure_light_contrast(fg, effective_bg)
            contrast_cache.set(cache_key, adjusted)
        }
        fg = adjusted
    }

    const bold = Boolean(cell.isBold())
    const italic = Boolean(cell.isItalic())
    const dim = Boolean(cell.isDim())
    const underline = Boolean(cell.isUnderline())
    const strikethrough = Boolean(cell.isStrikethrough())
    const flags = (bold ? 1 : 0) | (italic ? 2 : 0) | (dim ? 4 : 0) | (underline ? 8 : 0) | (strikethrough ? 16 : 0)

    return {
        key: `${fg ?? ""}|${bg ?? ""}|${flags}`,
        fg,
        bg,
        bold,
        italic,
        dim,
        underline,
        strikethrough
    }
}

function runs_have_same_style(a: TerminalStyledRun, b: TerminalStyledRun): boolean {
    return (
        a.fg === b.fg &&
        a.bg === b.bg &&
        a.bold === b.bold &&
        a.italic === b.italic &&
        a.dim === b.dim &&
        a.underline === b.underline &&
        a.strikethrough === b.strikethrough &&
        a.is_cursor === b.is_cursor
    )
}

function append_runs(target: TerminalStyledRun[], source: TerminalStyledRun[]): void {
    for (const run of source) {
        if (!run.text) continue
        const last = target[target.length - 1]
        if (last && runs_have_same_style(last, run)) {
            last.text += run.text
        } else {
            target.push({ ...run })
        }
    }
}

function trim_trailing_default_spaces(runs: TerminalStyledRun[]): void {
    while (runs.length > 0) {
        const last = runs[runs.length - 1]
        if (!last || last.bg || last.is_cursor) break
        const trimmed = last.text.replace(/[ \t]+$/, "")
        if (trimmed.length === 0) {
            runs.pop()
        } else {
            last.text = trimmed
            break
        }
    }
}

function line_is_visually_empty(line: TerminalStyledLine): boolean {
    for (const run of line.runs) {
        if (run.bg || run.is_cursor) return false
        if (run.text.trim().length > 0) return false
    }
    return true
}

export function extract_buffer_plain_text(term: Terminal): string {
    const buffer = term.buffer.active
    const logical_lines: string[] = []
    for (let row = 0; row < buffer.length; row++) {
        const line = buffer.getLine(row)
        if (!line) continue
        // Keep trailing spaces when the next row is a soft-wrap continuation of this one.
        const text = line.translateToString(!buffer.getLine(row + 1)?.isWrapped)
        if (line.isWrapped && logical_lines.length > 0) {
            logical_lines[logical_lines.length - 1] += text
        } else {
            logical_lines.push(text)
        }
    }
    return logical_lines.join("\n").trimEnd()
}

export function extract_buffer_snapshot(term: Terminal, options: ExtractSnapshotOptions): TerminalBufferSnapshot {
    const buffer = term.buffer.active
    const cols = term.cols
    const rows = term.rows
    const palette =
        options.theme === DARK_TERMINAL_THEME
            ? DARK_PALETTE
            : options.theme === LIGHT_TERMINAL_THEME
              ? LIGHT_PALETTE
              : build_palette(options.theme)
    const contrast_cache = new Map<string, string>()
    const cell_holder = buffer.getNullCell()
    const lines: TerminalStyledLine[] = []
    const show_cursor = Boolean(options.show_cursor)
    const cursor_abs_row = buffer.baseY + buffer.cursorY
    const cursor_col = Math.max(0, Math.min(buffer.cursorX, Math.max(0, cols - 1)))

    for (let row = 0; row < buffer.length; row++) {
        const line = buffer.getLine(row)
        if (!line) continue

        const is_cursor_row = show_cursor && row === cursor_abs_row
        const max_col = Math.min(line.length, cols)
        const scan_end = is_cursor_row ? Math.max(max_col, cursor_col + 1) : max_col
        const next_is_wrapped = Boolean(buffer.getLine(row + 1)?.isWrapped)
        const row_runs: TerminalStyledRun[] = []
        let active_key: string | null = null

        for (let col = 0; col < scan_end; col++) {
            const is_cursor_cell = is_cursor_row && col === cursor_col
            const cell = col < max_col ? line.getCell(col, cell_holder) : undefined
            if (cell && cell.getWidth() === 0) continue

            if (is_cursor_cell) {
                const chars = cell ? (cell.isInvisible() ? " " : cell.getChars() || " ") : " "
                active_key = null
                row_runs.push({ text: chars, is_cursor: true })
                continue
            }

            if (!cell) {
                if (active_key === "||0" && row_runs.length > 0) {
                    const last = row_runs[row_runs.length - 1]
                    if (last) last.text += " "
                } else {
                    active_key = "||0"
                    row_runs.push({ text: " " })
                }
                continue
            }

            const chars = cell.isInvisible() ? " " : cell.getChars() || " "
            const style = resolve_cell_style(cell, palette, options.theme, options.is_dark, contrast_cache)

            if (active_key === style.key && row_runs.length > 0) {
                const last = row_runs[row_runs.length - 1]
                if (last) last.text += chars
                continue
            }

            active_key = style.key
            const run: TerminalStyledRun = { text: chars }
            if (style.fg) run.fg = style.fg
            if (style.bg) run.bg = style.bg
            if (style.bold) run.bold = true
            if (style.italic) run.italic = true
            if (style.dim) run.dim = true
            if (style.underline) run.underline = true
            if (style.strikethrough) run.strikethrough = true
            row_runs.push(run)
        }

        if (!(options.unwrap_lines && next_is_wrapped)) {
            trim_trailing_default_spaces(row_runs)
        }

        if (options.unwrap_lines && line.isWrapped && lines.length > 0) {
            const prev_line = lines[lines.length - 1]
            if (prev_line) {
                append_runs(prev_line.runs, row_runs)
                if (!next_is_wrapped) {
                    trim_trailing_default_spaces(prev_line.runs)
                }
            }
        } else {
            lines.push({ runs: row_runs })
        }
    }

    while (lines.length > 0) {
        const last = lines[lines.length - 1]
        if (!last || !line_is_visually_empty(last)) break
        lines.pop()
    }

    return {
        buffer_type: buffer.type,
        cols,
        rows,
        lines
    }
}

export function format_paste_payload(text: string, bracketed_paste_mode: boolean): string {
    const normalized = text.replace(/\r?\n/g, "\r")
    return bracketed_paste_mode ? `\x1b[200~${normalized}\x1b[201~` : normalized
}

export function format_sgr_wheel_sequence(direction: "up" | "down", col: number, row: number): string {
    const button = direction === "up" ? 64 : 65
    return `\x1b[<${button};${Math.max(1, col)};${Math.max(1, row)}M`
}

export function map_keyboard_event_to_pty(
    event: TerminalKeyEventLike,
    application_cursor_keys: boolean,
    has_selection: boolean,
    include_printable = true
): string | null {
    if (event.isComposing || event.key === "Process" || event.keyCode === 229) return null
    // Preserve native OS/browser shortcuts (Cmd+C/V/A/R, etc.).
    if (event.metaKey) return null

    const { key, ctrlKey, altKey, shiftKey } = event

    // Allow Ctrl+C to copy when text is actively selected in the terminal viewport.
    if (ctrlKey && !altKey && key.toLowerCase() === "c" && has_selection) {
        return null
    }

    // Allow Ctrl+V / Ctrl+Shift+V to flow through native paste handler.
    if (ctrlKey && !altKey && key.toLowerCase() === "v") {
        return null
    }

    if (ctrlKey && !altKey && key.length === 1) {
        const upper = key.toUpperCase()
        const code = upper.charCodeAt(0)
        if (code >= 65 && code <= 90) {
            return String.fromCharCode(code - 64)
        }
        if (key === "[" || key === "3") return "\x1b"
        if (key === "\\" || key === "4") return "\x1c"
        if (key === "]" || key === "5") return "\x1d"
        if (key === "^" || key === "6") return "\x1e"
        if (key === "_" || key === "7") return "\x1f"
        if (key === " " || key === "2") return "\x00"
    }

    const cursor_prefix = application_cursor_keys ? "\x1bO" : "\x1b["

    switch (key) {
        case "Enter":
            return "\r"
        case "Backspace":
            return altKey ? "\x1b\x7f" : "\x7f"
        case "Tab":
            return shiftKey ? "\x1b[Z" : "\t"
        case "Escape":
            return "\x1b"
        case "ArrowUp":
            return `${cursor_prefix}A`
        case "ArrowDown":
            return `${cursor_prefix}B`
        case "ArrowRight":
            return `${cursor_prefix}C`
        case "ArrowLeft":
            return `${cursor_prefix}D`
        case "Home":
            return `${cursor_prefix}H`
        case "End":
            return `${cursor_prefix}F`
        case "Delete":
            return "\x1b[3~"
        case "Insert":
            return "\x1b[2~"
        case "PageUp":
            return "\x1b[5~"
        case "PageDown":
            return "\x1b[6~"
        default:
            break
    }

    if (key.length === 1 && !ctrlKey) {
        if (altKey) return `\x1b${key}`
        if (include_printable) return key
    }

    return null
}

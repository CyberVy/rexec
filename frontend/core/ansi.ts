import {
    DARK_TERMINAL_THEME,
    LIGHT_TERMINAL_THEME,
    ensure_light_contrast,
    get_terminal_palette,
    hex_from_rgb
} from "./terminal_buffer"
import type { TerminalStyledRun } from "./terminal_buffer"

export type AnsiStreamKind = "stdout" | "stderr"

export interface AnsiInputChunk {
    stream: AnsiStreamKind
    data: string
}

export interface ExecAnsiRun extends TerminalStyledRun {
    stream: AnsiStreamKind
}

interface SgrState {
    fg?: string
    bg?: string
    bold: boolean
    italic: boolean
    dim: boolean
    underline: boolean
    inverse: boolean
    strikethrough: boolean
}

interface StreamParseState {
    sgr: SgrState
    pending: string
}

const ESC = "\x1b"
const BEL = "\x07"

// Matches OSC (BEL or ST terminated), CSI, and 2-3 byte ESC sequences for plain-text stripping.
// eslint-disable-next-line no-control-regex
const STRIP_ANSI_PATTERN = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[()#][0-9A-Za-z]|[@-Z\\-_])/g

function create_default_sgr(): SgrState {
    return {
        fg: undefined,
        bg: undefined,
        bold: false,
        italic: false,
        dim: false,
        underline: false,
        inverse: false,
        strikethrough: false
    }
}

function clamp_byte(value: number): number {
    if (!Number.isFinite(value)) return 0
    return Math.max(0, Math.min(255, Math.round(value)))
}

function parse_extended_color(
    tokens: string[],
    start_index: number,
    palette: readonly string[]
): { color?: string; consumed: number } {
    const mode = Number.parseInt(tokens[start_index + 1] ?? "", 10)
    if (mode === 5) {
        const idx = Number.parseInt(tokens[start_index + 2] ?? "", 10)
        return {
            color: idx >= 0 && idx < palette.length ? palette[idx] : undefined,
            consumed: 2
        }
    }
    if (mode === 2) {
        const r = Number.parseInt(tokens[start_index + 2] ?? "", 10)
        const g = Number.parseInt(tokens[start_index + 3] ?? "", 10)
        const b = Number.parseInt(tokens[start_index + 4] ?? "", 10)
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
            return {
                color: hex_from_rgb(clamp_byte(r), clamp_byte(g), clamp_byte(b)),
                consumed: 4
            }
        }
        return { consumed: 4 }
    }
    return { consumed: 0 }
}

function parse_colon_extended_color(token: string, palette: readonly string[]): string | undefined {
    const parts = token.split(":")
    const mode = Number.parseInt(parts[1] ?? "", 10)
    if (mode === 5) {
        const idx = Number.parseInt(parts[2] ?? "", 10)
        return idx >= 0 && idx < palette.length ? palette[idx] : undefined
    }
    if (mode === 2) {
        // Supports both 38:2:r:g:b and ISO 8613-6 38:2:colorspace:r:g:b
        const offset = parts.length >= 6 ? 3 : 2
        const r = Number.parseInt(parts[offset] ?? "", 10)
        const g = Number.parseInt(parts[offset + 1] ?? "", 10)
        const b = Number.parseInt(parts[offset + 2] ?? "", 10)
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
            return hex_from_rgb(clamp_byte(r), clamp_byte(g), clamp_byte(b))
        }
    }
    return undefined
}

function apply_sgr_params(sgr: SgrState, raw_params: string, palette: readonly string[]): void {
    const tokens = raw_params === "" ? ["0"] : raw_params.split(";")
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i] ?? ""
        if (token.includes(":")) {
            const head = Number.parseInt(token.split(":")[0] ?? "", 10)
            if (head === 38) {
                sgr.fg = parse_colon_extended_color(token, palette)
            } else if (head === 48) {
                sgr.bg = parse_colon_extended_color(token, palette)
            }
            continue
        }

        const code = token === "" ? 0 : Number.parseInt(token, 10)
        if (Number.isNaN(code)) continue

        if (code === 0) {
            Object.assign(sgr, create_default_sgr())
        } else if (code === 1) {
            sgr.bold = true
        } else if (code === 2) {
            sgr.dim = true
        } else if (code === 3) {
            sgr.italic = true
        } else if (code === 4) {
            sgr.underline = true
        } else if (code === 7) {
            sgr.inverse = true
        } else if (code === 9) {
            sgr.strikethrough = true
        } else if (code === 22) {
            sgr.bold = false
            sgr.dim = false
        } else if (code === 23) {
            sgr.italic = false
        } else if (code === 24) {
            sgr.underline = false
        } else if (code === 27) {
            sgr.inverse = false
        } else if (code === 29) {
            sgr.strikethrough = false
        } else if (code >= 30 && code <= 37) {
            sgr.fg = palette[code - 30]
        } else if (code === 38) {
            const result = parse_extended_color(tokens, i, palette)
            if (result.color) sgr.fg = result.color
            i += result.consumed
        } else if (code === 39) {
            sgr.fg = undefined
        } else if (code >= 40 && code <= 47) {
            sgr.bg = palette[code - 40]
        } else if (code === 48) {
            const result = parse_extended_color(tokens, i, palette)
            if (result.color) sgr.bg = result.color
            i += result.consumed
        } else if (code === 49) {
            sgr.bg = undefined
        } else if (code >= 90 && code <= 97) {
            sgr.fg = palette[code - 90 + 8]
        } else if (code >= 100 && code <= 107) {
            sgr.bg = palette[code - 100 + 8]
        }
    }
}

function runs_have_same_style(a: ExecAnsiRun, b: ExecAnsiRun): boolean {
    return (
        a.stream === b.stream &&
        a.fg === b.fg &&
        a.bg === b.bg &&
        a.bold === b.bold &&
        a.italic === b.italic &&
        a.dim === b.dim &&
        a.underline === b.underline &&
        a.strikethrough === b.strikethrough
    )
}

function build_run(
    text: string,
    stream: AnsiStreamKind,
    sgr: SgrState,
    is_dark: boolean,
    default_fg: string,
    default_bg: string,
    contrast_cache: Map<string, string>
): ExecAnsiRun {
    let fg = sgr.fg
    let bg = sgr.bg

    if (sgr.inverse) {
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

    const run: ExecAnsiRun = { stream, text }
    if (fg) run.fg = fg
    if (bg) run.bg = bg
    if (sgr.bold) run.bold = true
    if (sgr.italic) run.italic = true
    if (sgr.dim) run.dim = true
    if (sgr.underline) run.underline = true
    if (sgr.strikethrough) run.strikethrough = true
    return run
}

function push_run(runs: ExecAnsiRun[], next: ExecAnsiRun): void {
    if (!next.text) return
    const prev = runs[runs.length - 1]
    if (prev && runs_have_same_style(prev, next)) {
        prev.text += next.text
        return
    }
    runs.push(next)
}

function find_csi_end(input: string, start: number): number {
    // start points right after "\x1b["
    let index = start
    while (index < input.length) {
        const code = input.charCodeAt(index)
        if (code >= 0x40 && code <= 0x7e) {
            return index
        }
        // Valid CSI parameter (0x30-0x3f) or intermediate (0x20-0x2f) bytes
        if (code < 0x20 || code > 0x3f) {
            return -2 // malformed
        }
        index++
    }
    return -1 // incomplete, wait for next chunk
}

function find_osc_end(input: string, start: number): { end: number; next_index: number } | null {
    // start points right after "\x1b]"
    for (let index = start; index < input.length; index++) {
        const ch = input[index]
        if (ch === BEL) {
            return { end: index, next_index: index + 1 }
        }
        if (ch === ESC && input[index + 1] === "\\") {
            return { end: index, next_index: index + 2 }
        }
    }
    return null
}

export function parse_ansi_chunks(chunks: readonly AnsiInputChunk[], is_dark: boolean): ExecAnsiRun[] {
    const palette = get_terminal_palette(is_dark)
    const theme = is_dark ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME
    const default_fg = theme.foreground ?? (is_dark ? "#eeeeee" : "#000000")
    const default_bg = theme.background ?? (is_dark ? "#000000" : "#ffffff")
    const contrast_cache = new Map<string, string>()

    const stream_states: Record<AnsiStreamKind, StreamParseState> = {
        stdout: { sgr: create_default_sgr(), pending: "" },
        stderr: { sgr: create_default_sgr(), pending: "" }
    }

    const runs: ExecAnsiRun[] = []

    for (const chunk of chunks) {
        const state = stream_states[chunk.stream]
        const input = state.pending + chunk.data
        state.pending = ""

        let text_start = 0
        let index = 0

        const flush_text = (end: number) => {
            if (end <= text_start) return
            const text = input.slice(text_start, end)
            push_run(runs, build_run(text, chunk.stream, state.sgr, is_dark, default_fg, default_bg, contrast_cache))
        }

        while (index < input.length) {
            const esc_index = input.indexOf(ESC, index)
            if (esc_index === -1) {
                flush_text(input.length)
                index = input.length
                break
            }

            flush_text(esc_index)

            if (esc_index + 1 >= input.length) {
                state.pending = ESC
                text_start = input.length
                break
            }

            const next_char = input[esc_index + 1]
            if (next_char === "[") {
                const end_index = find_csi_end(input, esc_index + 2)
                if (end_index === -1) {
                    state.pending = input.slice(esc_index)
                    text_start = input.length
                    break
                }
                if (end_index === -2) {
                    // Malformed CSI: skip the ESC prefix and keep scanning.
                    index = esc_index + 2
                    text_start = index
                    continue
                }
                if (input[end_index] === "m") {
                    const params = input.slice(esc_index + 2, end_index)
                    apply_sgr_params(state.sgr, params, palette)
                }
                index = end_index + 1
                text_start = index
                continue
            }

            if (next_char === "]") {
                const osc = find_osc_end(input, esc_index + 2)
                if (!osc) {
                    state.pending = input.slice(esc_index)
                    text_start = input.length
                    break
                }
                index = osc.next_index
                text_start = index
                continue
            }

            if (next_char === "(" || next_char === ")" || next_char === "#") {
                if (esc_index + 2 >= input.length) {
                    state.pending = input.slice(esc_index)
                    text_start = input.length
                    break
                }
                index = esc_index + 3
                text_start = index
                continue
            }

            // Two-byte ESC sequence (e.g. ESC =, ESC >)
            index = esc_index + 2
            text_start = index
        }
    }

    return runs
}

export function strip_ansi(text: string): string {
    return text.replace(STRIP_ANSI_PATTERN, "")
}

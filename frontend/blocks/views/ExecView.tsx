"use client"

import { Play, Square, Trash2, Copy, Check } from "lucide-react"
import { useState, useRef, useCallback, useMemo, useSyncExternalStore } from "react"
import type { CSSProperties } from "react"
import { Badge, Button, EmptyState, Text } from "@/components"
import { useController } from "@/components/hooks"
import { parse_ansi_chunks, strip_ansi } from "@/core/ansi"
import type { ExecAnsiRun } from "@/core/ansi"
import { exec_controller } from "@/core/controllers/exec_controller"
import { ExecShortcutBar } from "../shortcuts"

function subscribe_dark_mode(on_change: () => void): () => void {
    if (typeof window === "undefined") return () => {}
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    media.addEventListener("change", on_change)
    return () => media.removeEventListener("change", on_change)
}

function get_is_dark_snapshot(): boolean {
    return typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : true
}

function build_run_style(run: ExecAnsiRun): CSSProperties | undefined {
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

export function ExecView() {
    const exec_state = useController(exec_controller, {
        events: ["change"]
    })
    const is_dark = useSyncExternalStore(subscribe_dark_mode, get_is_dark_snapshot, () => true)
    const rendered_runs = useMemo(() => parse_ansi_chunks(exec_state.chunks, is_dark), [exec_state.chunks, is_dark])

    const [cmd_input, set_cmd_input] = useState(exec_state.command)
    const [cwd_input, set_cwd_input] = useState(exec_state.cwd)
    const [copied, set_copied] = useState(false)
    const output_ref = useRef<HTMLDivElement | null>(null)
    const was_near_bottom_ref = useRef(true)

    const handle_scroll = useCallback(() => {
        if (!output_ref.current) return
        const { scrollHeight, scrollTop, clientHeight } = output_ref.current
        was_near_bottom_ref.current = scrollHeight - scrollTop - clientHeight < 40
    }, [])

    const attach_output_container = useCallback((node: HTMLDivElement | null) => {
        output_ref.current = node
        if (!node) return

        const scroll_to_bottom_if_pinned = () => {
            if (!was_near_bottom_ref.current) return
            node.scrollTop = node.scrollHeight
        }

        scroll_to_bottom_if_pinned()

        const observer = new MutationObserver(scroll_to_bottom_if_pinned)
        observer.observe(node, {
            childList: true,
            subtree: true,
            characterData: true
        })

        return () => {
            observer.disconnect()
            if (output_ref.current === node) {
                output_ref.current = null
            }
        }
    }, [])

    const handle_run = (command_to_run?: string) => {
        const cmd = command_to_run ?? cmd_input
        if (!cmd.trim() || exec_state.is_running) return
        exec_controller.run(cmd, cwd_input.trim() || undefined)
    }

    const handle_key_down = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault()
            handle_run()
        }
    }

    const handle_copy_output = async () => {
        const text = strip_ansi(exec_state.chunks.map((c) => c.data).join(""))
        if (!text) return
        try {
            await navigator.clipboard.writeText(text)
            set_copied(true)
            setTimeout(() => set_copied(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    return (
        <div className="flex flex-col h-[calc(100vh-env(safe-area-inset-top))] p-4 gap-3 pb-24 min-h-0">
            {/* Command Input Bar */}
            <div className="flex flex-col gap-2 p-3 rounded-xl border border-ui-border bg-ui-fill-subtle shrink-0">
                <div className="flex items-center gap-2">
                    <Text variant="body" weight="bold" tone="inherit" mono className="text-emerald-500 pl-1">
                        {">"}
                    </Text>
                    <input
                        type="text"
                        value={cmd_input}
                        onChange={(e) => {
                            set_cmd_input(e.target.value)
                            exec_controller.set_command(e.target.value)
                        }}
                        onKeyDown={handle_key_down}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder="Command to execute (e.g. uname -a, ls -la)"
                        disabled={exec_state.is_running}
                        className="flex-1 px-3 py-1.5 rounded-lg bg-background border border-ui-border text-sm font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500/50 disabled:opacity-50"
                    />

                    {exec_state.is_running ? (
                        <Button
                            variant="unstyled"
                            onClick={() => exec_controller.abort()}
                            className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-ui-label-overlay font-medium text-xs font-mono"
                        >
                            <span className="inline-flex items-center gap-1.5">
                                <Square className="size-3" />
                                <Text variant="caption" weight="medium" tone="inherit" mono>
                                    Abort
                                </Text>
                            </span>
                        </Button>
                    ) : (
                        <Button
                            variant="unstyled"
                            onClick={() => handle_run()}
                            disabled={!cmd_input.trim()}
                            className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-xs font-mono shadow-sm"
                        >
                            <span className="inline-flex items-center gap-1.5">
                                <Play className="size-3" />
                                <Text variant="caption" weight="medium" tone="inherit" mono>
                                    Run
                                </Text>
                            </span>
                        </Button>
                    )}
                </div>

                <div className="flex items-center gap-2 text-xs">
                    <Text variant="footnote" tone="secondary" mono>
                        cwd:
                    </Text>
                    <input
                        type="text"
                        value={cwd_input}
                        onChange={(e) => {
                            set_cwd_input(e.target.value)
                            exec_controller.set_cwd(e.target.value)
                        }}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder="Optional working directory (e.g. /workspace)"
                        disabled={exec_state.is_running}
                        className="flex-1 max-w-sm px-2 py-0.5 rounded bg-background/50 border border-ui-border text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-emerald-500/50 disabled:opacity-50"
                    />
                </div>
            </div>

            <ExecShortcutBar
                disabled={exec_state.is_running}
                on_run={(command) => {
                    set_cmd_input(command)
                    exec_controller.set_command(command)
                    handle_run(command)
                }}
            />

            {/* Output Panel Header */}
            <div className="flex items-center justify-between text-xs px-1 shrink-0">
                <div className="flex items-center gap-2 font-mono">
                    {exec_state.is_running && (
                        <Text variant="footnote" tone="inherit" mono className="text-amber-500 flex items-center gap-1">
                            <span className="size-1.5 rounded-full bg-amber-500 animate-pulse" />
                            Streaming...
                        </Text>
                    )}
                    {exec_state.exit_code !== null && (
                        <Badge
                            tone="custom"
                            mono
                            className={
                                exec_state.exit_code === 0
                                    ? "border border-emerald-500/20 bg-emerald-500/10 font-semibold text-emerald-500"
                                    : "border border-red-500/20 bg-red-500/10 font-semibold text-red-500"
                            }
                        >
                            Exit: {exec_state.exit_code}
                        </Badge>
                    )}
                    {exec_state.duration_ms !== null && (
                        <Text variant="footnote" tone="secondary" mono className="text-[10px]">
                            ({exec_state.duration_ms}ms)
                        </Text>
                    )}
                </div>

                <div className="flex items-center gap-2">
                    <Button
                        variant="ghost"
                        shape="none"
                        onClick={handle_copy_output}
                        disabled={exec_state.chunks.length === 0}
                        className="px-1.5 py-0.5 rounded font-mono text-[11px]"
                    >
                        <span className="inline-flex items-center gap-1">
                            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                            <Text variant="footnote" tone="inherit" mono>
                                {copied ? "Copied" : "Copy"}
                            </Text>
                        </span>
                    </Button>

                    <Button
                        variant="ghost"
                        shape="none"
                        onClick={() => exec_controller.clear_output()}
                        disabled={exec_state.chunks.length === 0 && !exec_state.error}
                        className="px-1.5 py-0.5 rounded font-mono text-[11px]"
                    >
                        <span className="inline-flex items-center gap-1">
                            <Trash2 className="size-3" />
                            <Text variant="footnote" tone="inherit" mono>
                                Clear
                            </Text>
                        </span>
                    </Button>
                </div>
            </div>

            {/* Terminal / Output Viewport */}
            <div
                ref={attach_output_container}
                onScroll={handle_scroll}
                className="flex-1 min-h-0 overflow-auto rounded-xl p-3 bg-background text-foreground font-mono text-xs leading-relaxed select-text border border-ui-border shadow-inner"
            >
                {exec_state.chunks.length === 0 && !exec_state.error && !exec_state.is_running && (
                    <EmptyState
                        title="Execute a command to stream remote stdout / stderr in real time."
                        className="h-full font-mono"
                    />
                )}

                {rendered_runs.map((run, index) => (
                    <Text
                        key={index}
                        variant="caption"
                        tone={run.stream === "stderr" || run.fg ? "inherit" : "primary"}
                        mono
                        style={build_run_style(run)}
                        className={
                            run.stream === "stderr" && !run.fg
                                ? "text-amber-700 dark:text-amber-400 whitespace-pre-wrap"
                                : "whitespace-pre-wrap"
                        }
                    >
                        {run.text}
                    </Text>
                ))}

                {exec_state.error && (
                    <Text
                        as="div"
                        variant="caption"
                        tone="inherit"
                        mono
                        className="mt-2 text-red-700 dark:text-red-400 p-2 rounded bg-red-500/10 dark:bg-red-950/40 border border-red-500/30 dark:border-red-900/50"
                    >
                        Error: {exec_state.error}
                    </Text>
                )}
            </div>
        </div>
    )
}

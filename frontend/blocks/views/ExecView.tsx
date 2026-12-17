"use client"

import { Play, Square, Trash2, Copy, Check } from "lucide-react"
import { useState, useRef, useCallback, useMemo, useSyncExternalStore } from "react"
import type { CSSProperties } from "react"
import { Badge, Button, EmptyState, Text, TextField, view_switcher_controller } from "@/components"
import { useController } from "@/components/hooks"
import { parse_ansi_chunks, strip_ansi } from "@/core/ansi"
import type { ExecAnsiRun } from "@/core/ansi"
import { exec_controller } from "@/core/controllers/exec_controller"
import { session_controller } from "@/core/controllers/session_controller"
import { ExecShortcutBar } from "../shortcuts"
import { ViewTopBar } from "../ViewTopBar"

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
    const session_state = useController(session_controller, {
        events: ["change", "status_change"]
    })
    const active_agent = session_state.active_agent_id ? session_state.agents[session_state.active_agent_id] : null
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

    const has_status = exec_state.is_running || exec_state.exit_code !== null || exec_state.duration_ms !== null

    return (
        <div className="flex flex-col h-[calc(100vh-var(--ui-safe-top))] px-4 pt-3 pb-24 gap-2 min-h-0">
            <ViewTopBar active_view="exec">
                <Button
                    variant="ghost"
                    shape="none"
                    onClick={() => view_switcher_controller.switch_view("nodes")}
                    title={
                        active_agent
                            ? `Active node: ${active_agent.name} (${session_state.agent_online ? "Online" : "Offline"})`
                            : "Configure node agent"
                    }
                    className="flex-1 min-w-0 justify-start overflow-hidden h-7 px-2 rounded-md text-[11px] text-ui-label-secondary hover:text-ui-label-strong"
                >
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                        <span
                            className={`size-2 rounded-full shrink-0 ${
                                session_state.agent_online ? "bg-ui-success animate-pulse" : "bg-foreground/40"
                            }`}
                        />
                        <Text variant="footnote" tone="inherit" mono truncate>
                            {active_agent ? active_agent.name : "No Node"}
                        </Text>
                    </span>
                </Button>

                <div className="flex items-center gap-1 shrink-0">
                    <Button
                        variant="ghost"
                        shape="none"
                        onClick={handle_copy_output}
                        disabled={exec_state.chunks.length === 0}
                        title={copied ? "Copied" : "Copy output"}
                        aria-label={copied ? "Copied" : "Copy output"}
                        className="h-7 px-2 rounded-md text-[11px] text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <span className="inline-flex items-center gap-1">
                            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            <Text variant="footnote" tone="inherit" mono className="hidden sm:inline">
                                {copied ? "Copied" : "Copy"}
                            </Text>
                        </span>
                    </Button>

                    <Button
                        variant="ghost"
                        shape="none"
                        onClick={() => exec_controller.clear_output()}
                        disabled={exec_state.chunks.length === 0 && !exec_state.error}
                        title="Clear output"
                        aria-label="Clear output"
                        className="h-7 px-2 rounded-md text-[11px] text-ui-label-secondary hover:text-ui-label-strong"
                    >
                        <span className="inline-flex items-center gap-1">
                            <Trash2 className="size-3.5" />
                            <Text variant="footnote" tone="inherit" mono className="hidden sm:inline">
                                Clear
                            </Text>
                        </span>
                    </Button>
                </div>
            </ViewTopBar>

            {/* Command Input Bar */}
            <div className="flex flex-col gap-2 p-3 rounded-xl border border-ui-border bg-ui-fill-subtle shrink-0">
                <div className="flex items-center gap-2">
                    <Text variant="body" weight="bold" tone="inherit" mono className="text-decorative-emerald-500 pl-1">
                        {">"}
                    </Text>
                    <TextField
                        value={cmd_input}
                        on_change={(value) => {
                            set_cmd_input(value)
                            exec_controller.set_command(value)
                        }}
                        on_submit={(value) => handle_run(value)}
                        placeholder="Command to execute (e.g. uname -a, ls -la)"
                        disabled={exec_state.is_running}
                        shape="none"
                        padded={false}
                        input_text_class_name="text-sm font-mono text-foreground"
                        className="flex-1 rounded-lg py-1.5 bg-background"
                    />

                    {exec_state.is_running ? (
                        <Button
                            variant="unstyled"
                            onClick={() => exec_controller.abort()}
                            className="px-4 py-1.5 rounded-lg bg-ui-destructive hover:bg-ui-destructive/85 text-ui-label-overlay font-medium text-xs font-mono"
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
                            className="px-4 py-1.5 rounded-lg bg-decorative-emerald-600 hover:bg-decorative-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-xs font-mono shadow-sm"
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
                    <TextField
                        value={cwd_input}
                        on_change={(value) => {
                            set_cwd_input(value)
                            exec_controller.set_cwd(value)
                        }}
                        placeholder="Optional working directory (e.g. /workspace)"
                        disabled={exec_state.is_running}
                        shape="none"
                        padded={false}
                        input_padding_class_name="px-2"
                        input_text_class_name="text-xs font-mono text-foreground"
                        className="flex-1 max-w-sm rounded py-0.5 bg-background/50"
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

            {/* Output Panel Status */}
            {has_status && (
                <div className="flex items-center gap-2 text-xs px-1 font-mono shrink-0">
                    {exec_state.is_running && (
                        <Text
                            variant="footnote"
                            tone="inherit"
                            mono
                            className="text-decorative-amber-500 flex items-center gap-1"
                        >
                            <span className="size-1.5 rounded-full bg-decorative-amber-500 animate-pulse" />
                            Streaming...
                        </Text>
                    )}
                    {exec_state.exit_code !== null && (
                        <Badge
                            tone="custom"
                            mono
                            className={
                                exec_state.exit_code === 0
                                    ? "border border-ui-success/20 bg-ui-success/10 font-semibold text-ui-success"
                                    : "border border-ui-destructive/20 bg-ui-destructive/10 font-semibold text-ui-destructive"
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
            )}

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
                                ? "text-ui-warning whitespace-pre-wrap"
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
                        className="mt-2 text-ui-destructive p-2 rounded bg-ui-destructive/10 border border-ui-destructive/30"
                    >
                        Error: {exec_state.error}
                    </Text>
                )}
            </div>
        </div>
    )
}

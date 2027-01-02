"use client"

import { Play, Square, Trash2, Copy, Check, Layers, Loader2 } from "lucide-react"
import { useState, useRef, useCallback, useMemo } from "react"
import { Badge, Button, button_effects, EmptyState, Text, TextField, screen_switcher_controller } from "@/components"
import { useController, useMediaQuery } from "@/components/hooks"
import { parse_ansi_chunks, strip_ansi } from "@/core/ansi"
import { exec_controller } from "@/core/controllers/exec_controller"
import { get_total_running_tasks, session_controller } from "@/core/controllers/session_controller"
import { ExecShortcutBar } from "./ExecShortcutBar"
import { NodePickerButton, ViewTopBar, build_terminal_run_style } from "../shared"

export function ExecScreen() {
    const exec_state = useController(exec_controller, {
        events: ["change"]
    })
    const session_state = useController(session_controller, {
        events: ["change"]
    })

    const target_agent = exec_state.target_node_id ? session_state.agents[exec_state.target_node_id] : null
    const is_target_online = target_agent?.status === "online"
    const running_tasks_count = get_total_running_tasks(session_state)

    const is_dark = useMediaQuery("(prefers-color-scheme: dark)")
    const rendered_runs = useMemo(() => parse_ansi_chunks(exec_state.chunks, is_dark), [exec_state.chunks, is_dark])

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

    const handle_open_tasks = useCallback(() => {
        screen_switcher_controller.hide_toolbar()
        exec_controller.open_tasks_sheet()
    }, [])

    const handle_run = (command_to_run?: string) => {
        const cmd = command_to_run ?? exec_state.command
        if (!cmd.trim() || exec_state.is_running || exec_state.is_starting_detached) return
        void exec_controller.run(cmd)
    }

    const handle_run_detached = () => {
        if (!exec_state.command.trim() || exec_state.is_running || exec_state.is_starting_detached) return
        screen_switcher_controller.hide_toolbar()
        void exec_controller.run_detached().then((task) => {
            if (!task && !exec_controller.state.is_tasks_sheet_open) {
                screen_switcher_controller.show_toolbar()
            }
        })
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
            <ViewTopBar active_screen="exec">
                <NodePickerButton
                    selected_node_id={exec_state.target_node_id}
                    on_select={(node_id) => exec_controller.select_node(node_id)}
                    disabled={exec_state.is_running || exec_state.is_starting_detached}
                    className="max-w-32 sm:max-w-44"
                />

                <Button
                    variant="ghost"
                    shape="none"
                    motion="glass"
                    onClick={handle_open_tasks}
                    title="Detached Tasks"
                    aria-label="Detached Tasks"
                    className="h-7 px-2 rounded-lg text-[11px] shrink-0 bg-background/50 hover:bg-background/80 text-ui-label-secondary hover:text-ui-label-strong"
                >
                    <span className="inline-flex items-center gap-1.5">
                        <Layers className="size-3 shrink-0" />
                        <Text variant="footnote" tone="inherit" mono>
                            Tasks
                        </Text>
                        {running_tasks_count > 0 && (
                            <Badge
                                tone="custom"
                                shape="pill"
                                mono
                                className="px-1.5 py-0 text-[10px] bg-ui-warning-subtle text-ui-warning"
                            >
                                {running_tasks_count}
                            </Badge>
                        )}
                    </span>
                </Button>

                <div className="flex-1 min-w-0" />

                <div className="flex items-center gap-1 shrink-0">
                    <Button
                        variant="ghost"
                        shape="none"
                        motion="rubber"
                        click_effect={button_effects.bounce(1, 1.15)}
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
                        motion="rubber"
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
            <div className="flex flex-col gap-2 p-3 rounded-xl bg-ui-fill-subtle shrink-0">
                <div className="flex items-center gap-2">
                    <Text variant="body" weight="bold" tone="inherit" mono className="text-decorative-emerald-500 pl-1">
                        {">"}
                    </Text>
                    <TextField
                        value={exec_state.command}
                        on_change={(value) => exec_controller.set_command(value)}
                        on_submit={(value) => handle_run(value)}
                        placeholder="Command to execute (e.g. uname -a, ls -la)"
                        disabled={exec_state.is_running || exec_state.is_starting_detached}
                        shape="none"
                        bordered={false}
                        padded={false}
                        input_text_class_name="text-sm font-mono text-foreground"
                        className="flex-1 rounded-lg py-1.5 bg-background/80"
                    />

                    {exec_state.is_running ? (
                        <Button
                            variant="unstyled"
                            motion="rubber"
                            click_effect={button_effects.bounce(1, 1.15)}
                            onClick={() => exec_controller.abort()}
                            className="px-3.5 py-1.5 rounded-lg bg-ui-destructive hover:bg-ui-destructive/85 text-ui-label-overlay font-medium text-xs font-mono shrink-0"
                        >
                            <span className="inline-flex items-center gap-1.5">
                                <Square className="size-3" />
                                <Text variant="caption" weight="medium" tone="inherit" mono>
                                    Abort
                                </Text>
                            </span>
                        </Button>
                    ) : (
                        <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                                variant="unstyled"
                                motion="rubber"
                                click_effect={button_effects.bounce(1, 1.15)}
                                onClick={() => handle_run()}
                                disabled={
                                    !exec_state.command.trim() || !is_target_online || exec_state.is_starting_detached
                                }
                                title="Run command and stream output"
                                className="px-3.5 py-1.5 rounded-lg bg-decorative-emerald-600 hover:bg-decorative-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-ui-label-overlay font-medium text-xs font-mono shadow-sm"
                            >
                                <span className="inline-flex items-center gap-1.5">
                                    <Play className="size-3" />
                                    <Text variant="caption" weight="medium" tone="inherit" mono>
                                        Run
                                    </Text>
                                </span>
                            </Button>

                            <Button
                                variant="ghost"
                                shape="none"
                                motion="rubber"
                                click_effect={button_effects.bounce(1, 1.15)}
                                onClick={handle_run_detached}
                                disabled={
                                    !exec_state.command.trim() || !is_target_online || exec_state.is_starting_detached
                                }
                                title="Start as detached background task"
                                aria-label="Start as detached background task"
                                className="h-7 px-2.5 rounded-lg bg-background/80 hover:bg-background text-ui-label-strong font-mono text-xs"
                            >
                                <span className="inline-flex items-center gap-1">
                                    {exec_state.is_starting_detached ? (
                                        <Loader2 className="size-3 animate-spin" />
                                    ) : (
                                        <Layers className="size-3" />
                                    )}
                                    <Text
                                        variant="footnote"
                                        weight="medium"
                                        tone="inherit"
                                        mono
                                        className="hidden sm:inline"
                                    >
                                        Detach
                                    </Text>
                                </span>
                            </Button>
                        </div>
                    )}
                </div>

                <div className="flex items-center gap-2 text-xs">
                    <Text variant="footnote" tone="secondary" mono>
                        cwd:
                    </Text>
                    <TextField
                        value={exec_state.cwd}
                        on_change={(value) => exec_controller.set_cwd(value)}
                        placeholder="Optional working directory (e.g. /workspace)"
                        disabled={exec_state.is_running || exec_state.is_starting_detached}
                        shape="none"
                        bordered={false}
                        padded={false}
                        input_padding_class_name="px-2"
                        input_text_class_name="text-xs font-mono text-foreground"
                        className="flex-1 max-w-sm rounded-md py-0.5 bg-background/60"
                    />
                </div>
            </div>

            <ExecShortcutBar />

            {/* Output Panel Status */}
            {has_status && (
                <div className="flex items-center gap-2 text-xs px-1 font-mono shrink-0">
                    {exec_state.is_running && (
                        <Text
                            variant="footnote"
                            tone="inherit"
                            mono
                            className="text-ui-warning flex items-center gap-1"
                        >
                            <span className="size-1.5 rounded-full bg-ui-warning animate-pulse" />
                            Streaming...
                        </Text>
                    )}
                    {exec_state.exit_code !== null && (
                        <Badge
                            tone="custom"
                            mono
                            className={
                                exec_state.exit_code === 0
                                    ? "bg-ui-success-subtle font-semibold text-ui-success"
                                    : "bg-ui-destructive-subtle font-semibold text-ui-destructive"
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
                className="flex-1 min-h-0 overflow-auto rounded-xl p-3 bg-ui-fill-faint text-foreground font-mono text-xs leading-relaxed select-text"
            >
                {exec_state.chunks.length === 0 && !exec_state.error && !exec_state.is_running && (
                    <EmptyState
                        title={
                            is_target_online
                                ? "Run a command or launch a detached task."
                                : "Select an online node to execute commands."
                        }
                        className="h-full font-mono"
                    />
                )}

                {rendered_runs.map((run, index) => (
                    <Text
                        key={index}
                        variant="caption"
                        tone={run.stream === "stderr" || run.fg ? "inherit" : "primary"}
                        mono
                        style={build_terminal_run_style(run)}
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
                        className="mt-2 text-ui-destructive p-2.5 rounded-lg bg-ui-destructive-subtle"
                    >
                        Error: {exec_state.error}
                    </Text>
                )}
            </div>
        </div>
    )
}

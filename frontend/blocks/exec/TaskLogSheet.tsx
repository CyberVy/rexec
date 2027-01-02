"use client"

import { ArrowLeft, Check, Copy, Loader2, RefreshCw, Square, Terminal, X } from "lucide-react"
import { useCallback, useMemo, useRef, useState } from "react"
import { useController, useMediaQuery } from "@/components/hooks"
import {
    Alert,
    Badge,
    Button,
    button_effects,
    EmptyState,
    FullscreenSheet,
    Text,
    screen_switcher_controller
} from "@/components"
import { parse_ansi_chunks, strip_ansi } from "@/core/ansi"
import { describe_command, format_bytes, format_duration } from "@/core/format"
import { exec_controller } from "@/core/controllers/exec_controller"
import { session_controller } from "@/core/controllers/session_controller"
import { build_terminal_run_style } from "../shared"

export function TaskLogSheet() {
    const exec_state = useController(exec_controller, {
        events: ["change"]
    })
    const is_dark = useMediaQuery("(prefers-color-scheme: dark)")
    const viewer = exec_state.log_viewer

    const [copied_output, set_copied_output] = useState(false)
    const [copied_cmd, set_copied_cmd] = useState(false)
    const [confirm_kill_open, set_confirm_kill_open] = useState(false)

    const output_ref = useRef<HTMLDivElement | null>(null)
    const was_near_bottom_ref = useRef(true)

    const rendered_runs = useMemo(() => (viewer ? parse_ansi_chunks(viewer.chunks, is_dark) : []), [viewer, is_dark])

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

    const handle_close = useCallback(() => {
        set_confirm_kill_open(false)
        exec_controller.close_task_logs()
        if (!exec_controller.state.is_tasks_sheet_open) {
            screen_switcher_controller.show_toolbar()
        }
    }, [])

    const handle_copy_output = async () => {
        if (!viewer) return
        const text = strip_ansi(viewer.chunks.map((c) => c.data).join(""))
        if (!text) return
        try {
            await navigator.clipboard.writeText(text)
            set_copied_output(true)
            setTimeout(() => set_copied_output(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_copy_cmd = async () => {
        if (!viewer) return
        try {
            await navigator.clipboard.writeText(viewer.task.cmd)
            set_copied_cmd(true)
            setTimeout(() => set_copied_cmd(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_kill_task = async () => {
        if (!viewer) return
        try {
            await session_controller.kill_task(viewer.agent_id, viewer.task.task_id)
        } catch {
            // Error reflected in task refresh
        }
    }

    const task = viewer?.task ?? null
    const is_running = task?.status === "running"
    const elapsed_ms = task && viewer ? Math.max(0, (task.ended_at ?? viewer.updated_at) - task.started_at) : 0

    return (
        <>
            <FullscreenSheet
                open={Boolean(viewer)}
                on_close={handle_close}
                enable_escape={!confirm_kill_open}
                z_index={55}
                duration={250}
                safe_inset
            >
                {viewer && task && (
                    <div className="flex flex-col w-full h-full">
                        {/* Header */}
                        <div className="w-full max-w-3xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between gap-2 border-b border-ui-separator shrink-0">
                            <div className="flex items-center gap-2 min-w-0">
                                <Badge tone="subtle" shape="pill" mono className="px-2 text-[11px] max-w-28 truncate">
                                    {viewer.agent_name}
                                </Badge>
                                <Text variant="headline" mono truncate>
                                    {task.task_id.slice(0, 8)}
                                </Text>
                                {is_running ? (
                                    <Badge tone="custom" mono className="bg-ui-warning-subtle text-ui-warning gap-1">
                                        <Loader2 className="size-3 animate-spin" />
                                        Running
                                    </Badge>
                                ) : task.exit_code === 0 ? (
                                    <Badge tone="custom" mono className="bg-ui-success-subtle text-ui-success">
                                        Exit 0
                                    </Badge>
                                ) : task.exit_code !== null ? (
                                    <Badge tone="custom" mono className="bg-ui-destructive-subtle text-ui-destructive">
                                        Exit {task.exit_code}
                                    </Badge>
                                ) : (
                                    <Badge tone="custom" mono className="bg-ui-warning-subtle text-ui-warning">
                                        {task.signal ?? "Exited"}
                                    </Badge>
                                )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                                {is_running && (
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        shape="none"
                                        motion="rubber"
                                        onClick={() => set_confirm_kill_open(true)}
                                        title="Kill task"
                                        aria-label="Kill task"
                                        className="rounded-lg text-ui-destructive hover:bg-ui-destructive-subtle"
                                    >
                                        <Square className="size-3.5" />
                                    </Button>
                                )}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    shape="none"
                                    motion="rubber"
                                    onClick={handle_copy_output}
                                    disabled={viewer.chunks.length === 0}
                                    title={copied_output ? "Copied logs" : "Copy logs"}
                                    aria-label={copied_output ? "Copied logs" : "Copy logs"}
                                    className="rounded-lg"
                                >
                                    {copied_output ? <Check className="size-4" /> : <Copy className="size-4" />}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    shape="none"
                                    motion="rubber"
                                    click_effect={button_effects.spin(360)}
                                    onClick={() => void exec_controller.reload_task_logs()}
                                    title="Reload logs"
                                    aria-label="Reload logs"
                                    className="rounded-lg"
                                >
                                    <RefreshCw className={`size-4 ${viewer.is_streaming ? "animate-spin" : ""}`} />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    shape="none"
                                    motion="rubber"
                                    onClick={handle_close}
                                    className="rounded-lg"
                                    title="Close"
                                    aria-label="Close"
                                >
                                    <X className="size-5" />
                                </Button>
                            </div>
                        </div>

                        {/* Metadata */}
                        <div className="w-full max-w-3xl mx-auto px-2 sm:px-4 pt-3 pb-2 shrink-0">
                            <div className="flex flex-col gap-1.5 p-2.5 rounded-xl bg-ui-fill-subtle font-mono text-xs">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-1.5 min-w-0">
                                        <Terminal className="size-3.5 mt-0.5 shrink-0 text-ui-label-tertiary" />
                                        <Text variant="caption" weight="medium" mono className="break-all select-text">
                                            {task.cmd}
                                        </Text>
                                    </div>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        shape="none"
                                        onClick={handle_copy_cmd}
                                        title={copied_cmd ? "Copied command" : "Copy command"}
                                        aria-label={copied_cmd ? "Copied command" : "Copy command"}
                                        className="size-6 rounded-md shrink-0 text-ui-label-secondary hover:text-ui-label-strong"
                                    >
                                        {copied_cmd ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                    </Button>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-label-secondary text-[11px]">
                                    <span>{format_duration(elapsed_ms)}</span>
                                    <span>·</span>
                                    <span>{format_bytes(task.log_bytes)}</span>
                                    {viewer.truncated && (
                                        <>
                                            <span>·</span>
                                            <span className="text-ui-warning">truncated</span>
                                        </>
                                    )}
                                    {task.cwd && (
                                        <>
                                            <span>·</span>
                                            <span className="truncate">{task.cwd}</span>
                                        </>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Log Viewport */}
                        <div className="flex-1 min-h-0 w-full max-w-3xl mx-auto px-2 sm:px-4 pb-2 flex flex-col">
                            <div
                                ref={attach_output_container}
                                onScroll={handle_scroll}
                                className="flex-1 min-h-0 overflow-auto rounded-xl p-3 bg-ui-fill-faint text-foreground font-mono text-xs leading-relaxed select-text"
                            >
                                {viewer.chunks.length === 0 && !viewer.error && (
                                    <EmptyState
                                        title={viewer.is_streaming ? "Streaming task logs..." : "No output recorded."}
                                        glow={viewer.is_streaming}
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

                                {viewer.error && (
                                    <Text
                                        as="div"
                                        variant="caption"
                                        tone="inherit"
                                        mono
                                        className="mt-2 text-ui-destructive p-2.5 rounded-lg bg-ui-destructive-subtle"
                                    >
                                        Error: {viewer.error}
                                    </Text>
                                )}
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="flex justify-end px-2 my-2 shrink-0">
                            <Button
                                variant="outline"
                                shape="pill"
                                motion="glass"
                                click_effect={button_effects.nudge(-4, 0)}
                                className="w-16 h-10"
                                onClick={handle_close}
                                title="Back"
                                aria-label="Back"
                            >
                                <ArrowLeft className="size-4.5" />
                            </Button>
                        </div>
                    </div>
                )}
            </FullscreenSheet>

            <Alert
                open={confirm_kill_open && Boolean(viewer)}
                on_close={() => set_confirm_kill_open(false)}
                z_index={60}
                title="Kill Task"
                message={viewer ? `Terminate task on ${viewer.agent_name}?\n${describe_command(viewer.task.cmd)}` : ""}
                actions={[
                    { key: "cancel", label: "Cancel" },
                    {
                        key: "kill",
                        label: "Kill",
                        primary: true,
                        on_click: () => {
                            void handle_kill_task()
                        }
                    }
                ]}
            />
        </>
    )
}

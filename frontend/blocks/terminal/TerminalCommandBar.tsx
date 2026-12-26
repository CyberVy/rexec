"use client"

import { useState, useRef } from "react"
import { useController } from "@/components/hooks"
import { Button, button_effects, Text } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"

export function TerminalCommandBar() {
    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const is_connected = pty_state.status === "connected"

    const [command_input, set_command_input] = useState("")
    const [command_history, set_command_history] = useState<string[]>([])
    const [history_index, set_history_index] = useState(-1)
    const command_draft_ref = useRef("")
    const command_input_ref = useRef<HTMLTextAreaElement>(null)

    const submit_command = () => {
        if (!is_connected) return
        if (!command_input.trim()) return
        if (command_input.includes("\n")) {
            pty_controller.send_paste(command_input)
            pty_controller.send("\r")
        } else {
            pty_controller.send(command_input + "\r")
        }
        set_command_history((prev) => [command_input, ...prev.filter((c) => c !== command_input)].slice(0, 50))
        set_history_index(-1)
        command_draft_ref.current = ""
        set_command_input("")
    }

    const handle_command_submit = (e: React.FormEvent) => {
        e.preventDefault()
        submit_command()
    }

    const handle_command_keydown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return

        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault()
            submit_command()
            return
        }

        const selection_start = e.currentTarget.selectionStart ?? 0
        const selection_end = e.currentTarget.selectionEnd ?? 0
        const is_collapsed = selection_start === selection_end

        if (e.key === "ArrowUp") {
            if (!is_collapsed || command_input.slice(0, selection_start).includes("\n")) return
            e.preventDefault()
            if (command_history.length === 0) return
            const next_index = Math.min(history_index + 1, command_history.length - 1)
            if (history_index === -1) {
                command_draft_ref.current = command_input
            }
            set_history_index(next_index)
            set_command_input(command_history[next_index] ?? "")
        } else if (e.key === "ArrowDown") {
            if (!is_collapsed || command_input.slice(selection_end).includes("\n")) return
            e.preventDefault()
            if (history_index <= 0) {
                set_history_index(-1)
                set_command_input(command_draft_ref.current)
                return
            }
            const next_index = history_index - 1
            set_history_index(next_index)
            set_command_input(command_history[next_index] ?? "")
        }
    }

    return (
        <form onSubmit={handle_command_submit} className="flex items-end gap-2 px-3 py-2 text-xs font-mono">
            <Text variant="caption" weight="bold" tone="secondary" mono className="shrink-0 leading-6">
                $
            </Text>
            <div className="grid flex-1 min-w-0">
                <div
                    aria-hidden="true"
                    className="col-start-1 row-start-1 invisible whitespace-pre-wrap wrap-break-word py-0.5 max-h-[7.5rem] overflow-hidden text-xs leading-5 font-mono"
                >
                    {command_input ? `${command_input}\u200b` : "\u200b"}
                </div>
                <textarea
                    ref={command_input_ref}
                    rows={1}
                    value={command_input}
                    onChange={(e) => {
                        set_command_input(e.target.value)
                        if (history_index !== -1) {
                            set_history_index(-1)
                        }
                    }}
                    onKeyDown={handle_command_keydown}
                    placeholder={
                        is_connected
                            ? "Zero-latency input..."
                            : pty_state.status === "connecting"
                              ? "Zero-latency input (connecting)..."
                              : "Zero-latency input (draft)..."
                    }
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="col-start-1 row-start-1 w-full h-full max-h-[7.5rem] resize-none overflow-y-auto whitespace-pre-wrap wrap-break-word bg-transparent border-none outline-hidden py-0.5 text-foreground placeholder:text-ui-label-tertiary text-xs leading-5 font-mono min-w-0"
                />
            </div>
            <Button
                type="submit"
                motion="rubber"
                click_effect={button_effects.nudge(3, 0)}
                disabled={!is_connected || !command_input.trim()}
                className="h-6 px-2.5 rounded-lg bg-foreground text-background font-medium text-xs hover:opacity-90 disabled:opacity-25 disabled:pointer-events-none shrink-0"
            >
                Send
            </Button>
        </form>
    )
}

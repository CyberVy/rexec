"use client"

import { useState, useRef } from "react"
import { useController } from "@/components/hooks"
import { Button, Text } from "@/components"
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
    const command_input_ref = useRef<HTMLInputElement>(null)

    const handle_command_submit = (e: React.FormEvent) => {
        e.preventDefault()
        if (!is_connected) return
        const trimmed = command_input
        if (!trimmed) return
        pty_controller.send(trimmed + "\r")
        set_command_history((prev) => [trimmed, ...prev.filter((c) => c !== trimmed)].slice(0, 50))
        set_history_index(-1)
        command_draft_ref.current = ""
        set_command_input("")
    }

    const handle_command_keydown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === "ArrowUp") {
            e.preventDefault()
            if (command_history.length === 0) return
            const next_index = Math.min(history_index + 1, command_history.length - 1)
            if (history_index === -1) {
                command_draft_ref.current = command_input
            }
            set_history_index(next_index)
            set_command_input(command_history[next_index] ?? "")
        } else if (e.key === "ArrowDown") {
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

    const handle_paste_event = (e: React.ClipboardEvent<HTMLInputElement>) => {
        const text = e.clipboardData.getData("text")
        if (text.includes("\n")) {
            if (!is_connected) return
            e.preventDefault()
            pty_controller.send_paste(text)
        }
    }

    return (
        <form
            onSubmit={handle_command_submit}
            className="shrink-0 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-ui-fill-subtle border border-ui-border text-xs font-mono"
        >
            <Text variant="caption" weight="bold" tone="secondary" mono className="select-none shrink-0">
                $
            </Text>
            <input
                ref={command_input_ref}
                type="text"
                value={command_input}
                onChange={(e) => {
                    set_command_input(e.target.value)
                    if (history_index !== -1) {
                        set_history_index(-1)
                    }
                }}
                onKeyDown={handle_command_keydown}
                onPaste={handle_paste_event}
                placeholder={
                    is_connected
                        ? "Type command or paste..."
                        : pty_state.status === "connecting"
                          ? "Connecting terminal (type to draft)..."
                          : "Terminal disconnected (type to draft)..."
                }
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="flex-1 bg-transparent border-none outline-hidden text-foreground placeholder:text-muted-foreground text-xs font-mono min-w-0"
            />
            <Button
                type="submit"
                disabled={!is_connected || !command_input.trim()}
                className="px-2.5 py-1 rounded bg-foreground text-background font-medium text-xs hover:opacity-90 disabled:opacity-25 disabled:pointer-events-none shrink-0 transition"
            >
                Send
            </Button>
        </form>
    )
}

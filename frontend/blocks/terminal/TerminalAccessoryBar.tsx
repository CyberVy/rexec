"use client"

import { useController } from "@/components/hooks"
import { Button, HorizontalScroller } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"

interface AccessoryKey {
    label: string
    payload: string
    app_cursor_payload?: string
    title?: string
}

const ACCESSORY_KEYS: AccessoryKey[] = [
    { label: "ESC", payload: "\x1b", title: "Escape" },
    { label: "TAB", payload: "\t", title: "Tab" },
    { label: "ENTER", payload: "\r", title: "Enter" },
    { label: "DEL", payload: "\x7f", title: "Delete" },
    { label: "^C", payload: "\x03", title: "Interrupt (SIGINT)" },
    { label: "←", payload: "\x1b[D", app_cursor_payload: "\x1bOD", title: "Left" },
    { label: "→", payload: "\x1b[C", app_cursor_payload: "\x1bOC", title: "Right" },
    { label: "↑", payload: "\x1b[A", app_cursor_payload: "\x1bOA", title: "Up" },
    { label: "↓", payload: "\x1b[B", app_cursor_payload: "\x1bOB", title: "Down" },
    { label: "^D", payload: "\x04", title: "EOF (Exit)" },
    { label: "^Z", payload: "\x1a", title: "Suspend (SIGTSTP)" },
    { label: "^L", payload: "\x0c", title: "Clear Screen" },
    { label: "HOME", payload: "\x1b[H", title: "Line Start" },
    { label: "END", payload: "\x1b[F", title: "Line End" },
    { label: "PGUP", payload: "\x1b[5~", title: "Page Up" },
    { label: "PGDN", payload: "\x1b[6~", title: "Page Down" },
    { label: "|", payload: "|", title: "Pipe" },
    { label: "~", payload: "~", title: "Tilde" },
    { label: "/", payload: "/", title: "Slash" },
    { label: "-", payload: "-", title: "Dash" },
    { label: "_", payload: "_", title: "Underscore" }
]

export interface TerminalAccessoryBarProps {
    embedded?: boolean
}

export function TerminalAccessoryBar({ embedded = false }: TerminalAccessoryBarProps = {}) {
    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })
    const is_connected = pty_state.status === "connected"

    return (
        <HorizontalScroller
            className={
                embedded
                    ? "shrink-0 items-center gap-1 h-9 px-1.5 text-xs font-mono"
                    : "shrink-0 items-center gap-1.5 py-1 px-1.5 rounded-lg bg-ui-fill-subtle border border-ui-border text-xs font-mono"
            }
        >
            {ACCESSORY_KEYS.map((key) => (
                <Button
                    key={key.label}
                    type="button"
                    variant="unstyled"
                    title={key.title}
                    disabled={!is_connected}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => {
                        if (!is_connected) return
                        pty_controller.send_key(key.payload, key.app_cursor_payload)
                    }}
                    className="px-2.5 py-1 rounded bg-ui-fill-hover hover:bg-ui-fill-solid/15 active:bg-ui-fill-solid/25 text-foreground font-medium shrink-0 disabled:opacity-40 disabled:pointer-events-none"
                >
                    {key.label}
                </Button>
            ))}
        </HorizontalScroller>
    )
}

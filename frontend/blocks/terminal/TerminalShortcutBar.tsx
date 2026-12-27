"use client"

import { useState, useCallback } from "react"
import { useController } from "@/components/hooks"
import { Button, Segmented, Text, TextField, screen_switcher_controller } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"
import { pty_shortcut_controller, type PtyShortcutKind } from "@/core/controllers/pty_shortcut_controller"
import { ShortcutEditorField, ShortcutEditorSheet, ShortcutStrip } from "../shared"

interface TerminalShortcutForm {
    label: string
    payload: string
    kind: PtyShortcutKind
}

const EMPTY_FORM: TerminalShortcutForm = { label: "", payload: "", kind: "command" }

function send_terminal_shortcut(kind: PtyShortcutKind, payload: string): void {
    if (kind === "command") {
        const command = payload.trim()
        if (!command) return
        pty_controller.send(command + "\r")
        return
    }
    if (!payload) return
    pty_controller.send(payload)
}

export interface TerminalShortcutBarProps {
    embedded?: boolean
}

export function TerminalShortcutBar({ embedded = false }: TerminalShortcutBarProps = {}) {
    const pty_state = useController(pty_controller, { events: ["change"] })
    const is_connected = pty_state.status === "connected"
    const shortcut_state = useController(pty_shortcut_controller, { events: ["change"] })
    const [is_editor_open, set_is_editor_open] = useState(false)
    const [editing_id, set_editing_id] = useState<string | null>(null)
    const [form, set_form] = useState<TerminalShortcutForm>(EMPTY_FORM)

    const reset_form = useCallback(() => {
        set_editing_id(null)
        set_form(EMPTY_FORM)
    }, [])

    const handle_open_editor = useCallback(() => {
        screen_switcher_controller.hide_toolbar()
        set_is_editor_open(true)
    }, [])

    const handle_close_editor = useCallback(() => {
        screen_switcher_controller.show_toolbar()
        set_is_editor_open(false)
        reset_form()
    }, [reset_form])

    const handle_save = (event: React.FormEvent) => {
        event.preventDefault()
        const payload = form.kind === "key" ? form.payload : form.payload.trim()
        if (!payload) return
        if (editing_id) {
            pty_shortcut_controller.update(editing_id, form)
        } else {
            pty_shortcut_controller.add(form)
        }
        reset_form()
    }

    return (
        <>
            <ShortcutStrip
                items={shortcut_state.items.map((item) => ({
                    id: item.id,
                    label: item.label,
                    title: item.kind === "key" ? `Keys: ${item.payload}` : item.payload,
                    note: item.kind === "key" ? "key" : undefined
                }))}
                disabled={!is_connected}
                embedded={embedded}
                manage_label="Edit terminal shortcuts"
                on_select={(id) => {
                    if (!is_connected) return
                    const item = shortcut_state.items.find((entry) => entry.id === id)
                    if (!item) return
                    send_terminal_shortcut(item.kind, item.payload)
                }}
                on_manage={handle_open_editor}
            />
            <ShortcutEditorSheet
                title="Terminal Shortcuts"
                open={is_editor_open}
                editing_id={editing_id}
                entries={shortcut_state.items.map((item) => ({
                    id: item.id,
                    label: item.label,
                    detail: item.kind === "key" ? `key  ${item.payload}` : item.payload
                }))}
                on_close={handle_close_editor}
                on_edit={(id) => {
                    const item = shortcut_state.items.find((entry) => entry.id === id)
                    if (!item) return
                    set_editing_id(id)
                    set_form({ label: item.label, payload: item.payload, kind: item.kind })
                }}
                on_remove={(id) => {
                    pty_shortcut_controller.remove(id)
                    if (editing_id === id) reset_form()
                }}
                on_move={(id, offset) => pty_shortcut_controller.move(id, offset)}
            >
                <form onSubmit={handle_save} className="flex flex-col gap-3">
                    <ShortcutEditorField label="Label">
                        <TextField
                            value={form.label}
                            on_change={(label) => set_form((prev) => ({ ...prev, label }))}
                            placeholder="Shown on the chip. Defaults to the payload."
                            bordered={false}
                            input_text_class_name="text-sm font-mono text-foreground"
                            className="bg-ui-fill-subtle"
                        />
                    </ShortcutEditorField>
                    <div className="flex flex-col gap-1.5">
                        <Text variant="caption" tone="secondary" mono>
                            Send as
                        </Text>
                        <Segmented
                            options={[
                                { value: "command", label: "Command" },
                                { value: "key", label: "Keys" }
                            ]}
                            value={form.kind}
                            on_change={(kind) => {
                                if (kind !== "command" && kind !== "key") return
                                set_form((prev) => ({ ...prev, kind }))
                            }}
                            track_class_name="rounded-xl bg-ui-fill-subtle p-1 w-fit"
                            segment_class_name="px-3 py-1 rounded-lg text-xs font-mono"
                            selected_class_name="bg-ui-fill-solid text-ui-label-inverse"
                            idle_class_name="text-ui-label-secondary hover:text-ui-label-strong"
                        />
                    </div>
                    <ShortcutEditorField label={form.kind === "command" ? "Command" : "Keys"}>
                        <TextField
                            value={form.payload}
                            on_change={(payload) => set_form((prev) => ({ ...prev, payload }))}
                            placeholder={form.kind === "command" ? "ls -la" : "q"}
                            bordered={false}
                            input_text_class_name="text-sm font-mono text-foreground"
                            className="bg-ui-fill-subtle"
                        />
                    </ShortcutEditorField>
                    <Text as="p" variant="footnote" tone="secondary" mono>
                        {form.kind === "command"
                            ? "Sent as one line, then Enter."
                            : "Sent exactly as typed, with no Enter. Use this inside a full-screen program."}
                    </Text>
                    <div className="flex items-center justify-end gap-3">
                        {editing_id && (
                            <Button variant="ghost" size="md" onClick={reset_form} className="font-mono">
                                Cancel
                            </Button>
                        )}
                        <Button
                            type="submit"
                            variant="primary"
                            size="md"
                            disabled={form.kind === "key" ? form.payload.length === 0 : !form.payload.trim()}
                            className="font-mono"
                        >
                            {editing_id ? "Save" : "Add"}
                        </Button>
                    </div>
                </form>
            </ShortcutEditorSheet>
        </>
    )
}

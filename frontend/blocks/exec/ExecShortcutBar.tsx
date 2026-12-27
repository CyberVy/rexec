"use client"

import { useState, useCallback } from "react"
import { useController } from "@/components/hooks"
import { Button, TextField, screen_switcher_controller } from "@/components"
import { exec_controller } from "@/core/controllers/exec_controller"
import { exec_shortcut_controller } from "@/core/controllers/exec_shortcut_controller"
import { ShortcutEditorField, ShortcutEditorSheet, ShortcutStrip } from "../shared"

interface ExecShortcutForm {
    label: string
    command: string
}

const EMPTY_FORM: ExecShortcutForm = { label: "", command: "" }

export function ExecShortcutBar() {
    const exec_state = useController(exec_controller, { events: ["change"] })
    const shortcut_state = useController(exec_shortcut_controller, { events: ["change"] })
    const [is_editor_open, set_is_editor_open] = useState(false)
    const [editing_id, set_editing_id] = useState<string | null>(null)
    const [form, set_form] = useState<ExecShortcutForm>(EMPTY_FORM)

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
        if (!form.command.trim()) return
        if (editing_id) {
            exec_shortcut_controller.update(editing_id, form)
        } else {
            exec_shortcut_controller.add(form)
        }
        reset_form()
    }

    return (
        <>
            <ShortcutStrip
                items={shortcut_state.items.map((item) => ({
                    id: item.id,
                    label: item.label,
                    title: item.command
                }))}
                disabled={exec_state.is_running}
                manage_label="Edit exec shortcuts"
                on_select={(id) => {
                    if (exec_state.is_running) return
                    const item = shortcut_state.items.find((entry) => entry.id === id)
                    if (!item) return
                    void exec_controller.run(item.command)
                }}
                on_manage={handle_open_editor}
            />
            <ShortcutEditorSheet
                title="Exec Shortcuts"
                open={is_editor_open}
                editing_id={editing_id}
                entries={shortcut_state.items.map((item) => ({
                    id: item.id,
                    label: item.label,
                    detail: item.command
                }))}
                on_close={handle_close_editor}
                on_edit={(id) => {
                    const item = shortcut_state.items.find((entry) => entry.id === id)
                    if (!item) return
                    set_editing_id(id)
                    set_form({ label: item.label, command: item.command })
                }}
                on_remove={(id) => {
                    exec_shortcut_controller.remove(id)
                    if (editing_id === id) reset_form()
                }}
                on_move={(id, offset) => exec_shortcut_controller.move(id, offset)}
            >
                <form onSubmit={handle_save} className="flex flex-col gap-3">
                    <ShortcutEditorField label="Label">
                        <TextField
                            value={form.label}
                            on_change={(label) => set_form((prev) => ({ ...prev, label }))}
                            placeholder="Shown on the chip. Defaults to the command."
                            bordered={false}
                            input_text_class_name="text-sm font-mono text-foreground"
                            className="bg-ui-fill-subtle"
                        />
                    </ShortcutEditorField>
                    <ShortcutEditorField label="Command">
                        <TextField
                            value={form.command}
                            on_change={(command) => set_form((prev) => ({ ...prev, command }))}
                            placeholder="uname -a"
                            bordered={false}
                            input_text_class_name="text-sm font-mono text-foreground"
                            className="bg-ui-fill-subtle"
                        />
                    </ShortcutEditorField>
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
                            disabled={!form.command.trim()}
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

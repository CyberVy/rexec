"use client"

import { ArrowLeft, Check, Copy, Download, Upload, X } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { useController } from "@/components/hooks"
import { Button, button_effects, FullscreenSheet, Segmented, Text, TextArea } from "@/components"
import { parse_nodes_config } from "@/core/node_config"
import { session_controller } from "@/core/controllers/session_controller"

export interface NodeConfigSheetProps {
    open: boolean
    on_close: () => void
}

type ConfigMode = "export" | "import"

export function NodeConfigSheet({ open, on_close }: NodeConfigSheetProps) {
    const session = useController(session_controller, {
        events: ["change"]
    })

    const [mode, set_mode] = useState<ConfigMode>("export")
    const [copied, set_copied] = useState(false)
    const [import_text, set_import_text] = useState("")
    const [import_result, set_import_result] = useState<string | null>(null)
    const [import_error, set_import_error] = useState<string | null>(null)
    const file_input_ref = useRef<HTMLInputElement | null>(null)

    const exported_json = useMemo(() => session_controller.export_nodes_config(), [session.agent_ids, session.agents])

    const import_preview = useMemo(() => {
        const trimmed = import_text.trim()
        if (!trimmed) return null
        try {
            const parsed = parse_nodes_config(trimmed)
            const existing_names = new Set(Object.values(session.agents).map((agent) => agent.name))
            let added = 0
            let updated = 0
            for (const item of parsed) {
                if (existing_names.has(item.name)) {
                    updated += 1
                } else {
                    added += 1
                }
            }
            return { ok: true as const, total: parsed.length, added, updated }
        } catch (err) {
            return {
                ok: false as const,
                error: err instanceof Error ? err.message : String(err)
            }
        }
    }, [import_text, session.agents])

    const handle_copy_export = async () => {
        try {
            await navigator.clipboard.writeText(exported_json)
            set_copied(true)
            setTimeout(() => set_copied(false), 1500)
        } catch {
            // Ignore clipboard errors
        }
    }

    const handle_download_export = () => {
        const blob = new Blob([exported_json], { type: "application/json" })
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.download = "config.json"
        link.click()
        URL.revokeObjectURL(url)
    }

    const handle_file_change = (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        event.target.value = ""
        if (!file) return
        void file.text().then((content) => {
            set_import_text(content)
            set_import_error(null)
            set_import_result(null)
        })
    }

    const handle_import = () => {
        if (!import_text.trim()) return
        try {
            const result = session_controller.import_nodes_config(import_text)
            set_import_error(null)
            set_import_result(`Imported: ${result.added} added, ${result.updated} updated`)
            set_import_text("")
        } catch (err) {
            set_import_result(null)
            set_import_error(err instanceof Error ? err.message : String(err))
        }
    }

    return (
        <FullscreenSheet open={open} on_close={on_close} duration={250} safe_inset>
            <div className="flex flex-col w-full h-full">
                {/* Header */}
                <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between gap-2 border-b border-ui-separator shrink-0">
                    <Text variant="headline" mono>
                        Node Config
                    </Text>
                    <Button
                        variant="ghost"
                        size="icon"
                        shape="none"
                        motion="rubber"
                        onClick={on_close}
                        className="rounded-lg"
                        title="Close"
                        aria-label="Close"
                    >
                        <X className="size-5" />
                    </Button>
                </div>

                {/* Body */}
                <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-4 flex flex-col gap-4 font-mono">
                        <div className="flex items-center justify-between gap-2">
                            <Segmented
                                value={mode}
                                on_change={(val) => {
                                    set_mode(val as ConfigMode)
                                    set_import_error(null)
                                    set_import_result(null)
                                }}
                                options={[
                                    { value: "export", label: "Export" },
                                    { value: "import", label: "Import" }
                                ]}
                            />
                            <Text variant="footnote" tone="tertiary" mono>
                                config.json
                            </Text>
                        </div>

                        {mode === "export" ? (
                            <>
                                <pre className="p-3 rounded-xl bg-ui-fill-subtle text-foreground text-xs leading-relaxed overflow-auto max-h-80 select-text">
                                    {exported_json}
                                </pre>

                                <div className="flex items-center justify-end gap-2">
                                    <Button
                                        variant="ghost"
                                        size="md"
                                        shape="none"
                                        motion="rubber"
                                        onClick={handle_copy_export}
                                        className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover font-mono"
                                    >
                                        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                                        {copied ? "Copied" : "Copy JSON"}
                                    </Button>
                                    <Button
                                        variant="primary"
                                        size="md"
                                        shape="none"
                                        motion="rubber"
                                        onClick={handle_download_export}
                                        className="rounded-lg font-mono"
                                    >
                                        <Download className="size-4" />
                                        Download
                                    </Button>
                                </div>
                            </>
                        ) : (
                            <>
                                <input
                                    ref={file_input_ref}
                                    type="file"
                                    accept=".json,application/json"
                                    onChange={handle_file_change}
                                    className="hidden"
                                />

                                <div className="flex items-center justify-between gap-2">
                                    <Text variant="footnote" tone="secondary" mono>
                                        Paste config.json or load file
                                    </Text>
                                    <Button
                                        variant="ghost"
                                        size="xs"
                                        shape="none"
                                        motion="rubber"
                                        onClick={() => file_input_ref.current?.click()}
                                        className="rounded-lg bg-ui-fill-subtle hover:bg-ui-fill-hover font-mono"
                                    >
                                        <Upload className="size-3.5" />
                                        Load File
                                    </Button>
                                </div>

                                <TextArea
                                    value={import_text}
                                    on_change={(val) => {
                                        set_import_text(val)
                                        set_import_error(null)
                                        set_import_result(null)
                                    }}
                                    placeholder={
                                        '{\n  "nodes": {\n    "gpu-a100": {\n      "hub_url": "https://...",\n      "token": "..."\n    }\n  }\n}'
                                    }
                                    rows={10}
                                    className="font-mono text-xs bg-ui-fill-subtle"
                                />

                                {import_preview &&
                                    (import_preview.ok ? (
                                        <Text variant="footnote" tone="secondary" mono>
                                            {import_preview.total} node(s): {import_preview.added} new,{" "}
                                            {import_preview.updated} updated
                                        </Text>
                                    ) : (
                                        <Text variant="footnote" tone="inherit" mono className="text-ui-destructive">
                                            {import_preview.error}
                                        </Text>
                                    ))}

                                {import_error && (
                                    <Text variant="footnote" tone="inherit" mono className="text-ui-destructive">
                                        {import_error}
                                    </Text>
                                )}

                                {import_result && (
                                    <Text variant="footnote" tone="inherit" mono className="text-ui-success">
                                        {import_result}
                                    </Text>
                                )}

                                <div className="flex items-center justify-end gap-2">
                                    <Button
                                        variant="primary"
                                        size="md"
                                        shape="none"
                                        motion="rubber"
                                        disabled={!import_preview?.ok}
                                        onClick={handle_import}
                                        className="rounded-lg font-mono"
                                    >
                                        <Check className="size-4" />
                                        Merge Import
                                    </Button>
                                </div>
                            </>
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
                        onClick={on_close}
                        title="Back"
                        aria-label="Back"
                    >
                        <ArrowLeft className="size-4.5" />
                    </Button>
                </div>
            </div>
        </FullscreenSheet>
    )
}

"use client"

import { ArrowLeft, X, Trash2 } from "lucide-react"
import type { ReactNode } from "react"
import { Button, button_effects, EmptyState, FullscreenSheet, List, ListRow, SectionHeader, Text } from "@/components"
export interface ShortcutEditorSheetEntry {
    id: string
    label: string
    detail: string
}

export interface ShortcutEditorSheetProps {
    title: string
    open: boolean
    entries: ShortcutEditorSheetEntry[]
    editing_id: string | null
    on_close: () => void
    on_edit: (id: string) => void
    on_remove: (id: string) => void
    on_move: (id: string, offset: -1 | 1) => void
    children: ReactNode
}

export function ShortcutEditorField({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="flex flex-col gap-1.5">
            <Text variant="caption" tone="secondary" mono>
                {label}
            </Text>
            {children}
        </label>
    )
}

export function ShortcutEditorSheet({
    title,
    open,
    entries,
    editing_id,
    on_close,
    on_edit,
    on_remove,
    on_move,
    children
}: ShortcutEditorSheetProps) {
    return (
        <FullscreenSheet open={open} on_close={on_close} duration={250} safe_inset>
            <div className="flex flex-col w-full h-full">
                <div className="w-full max-w-xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between border-b border-ui-separator shrink-0">
                    <Text variant="headline" mono>
                        {title}
                    </Text>
                    <Button
                        variant="ghost"
                        size="icon"
                        shape="none"
                        motion="rubber"
                        onClick={on_close}
                        className="rounded-lg"
                        title="Close"
                    >
                        <X className="size-5" />
                    </Button>
                </div>

                <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                    <div className="w-full max-w-xl mx-auto flex flex-col gap-4 px-2 sm:px-4 py-4">
                        {children}

                        <div className="flex flex-col gap-2">
                            <SectionHeader title="Saved Shortcuts" count={entries.length} className="font-mono" />
                            {entries.length === 0 ? (
                                <EmptyState title="No shortcuts yet." className="font-mono" />
                            ) : (
                                <List inset={false}>
                                    {entries.map((entry, index) => {
                                        const is_editing = entry.id === editing_id
                                        return (
                                            <ListRow
                                                key={entry.id}
                                                size="sm"
                                                variant={is_editing ? "filled" : "plain"}
                                                on_click={() => on_edit(entry.id)}
                                                title={
                                                    <Text variant="body" weight="medium" tone="inherit" mono>
                                                        {entry.label}
                                                    </Text>
                                                }
                                                subtitle={
                                                    <Text variant="footnote" tone="inherit" mono>
                                                        {entry.detail}
                                                    </Text>
                                                }
                                                trailing={
                                                    <>
                                                        <Button
                                                            variant="ghost"
                                                            shape="none"
                                                            click_effect={button_effects.nudge(0, -4)}
                                                            title="Move earlier"
                                                            disabled={index === 0}
                                                            onClick={() => on_move(entry.id, -1)}
                                                            className="px-1.5 py-1 rounded text-xs font-mono"
                                                        >
                                                            ↑
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            shape="none"
                                                            click_effect={button_effects.nudge(0, 4)}
                                                            title="Move later"
                                                            disabled={index === entries.length - 1}
                                                            onClick={() => on_move(entry.id, 1)}
                                                            className="px-1.5 py-1 rounded text-xs font-mono"
                                                        >
                                                            ↓
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            shape="none"
                                                            title="Delete shortcut"
                                                            onClick={() => on_remove(entry.id)}
                                                            className="size-7 rounded-lg text-ui-label-tertiary hover:bg-ui-destructive-subtle hover:text-ui-destructive"
                                                        >
                                                            <Trash2 className="size-3.5" />
                                                        </Button>
                                                    </>
                                                }
                                            />
                                        )
                                    })}
                                </List>
                            )}
                        </div>
                    </div>
                </div>

                <div className="flex justify-end px-2 my-2 shrink-0">
                    <Button
                        variant="outline"
                        shape="pill"
                        motion="glass"
                        click_effect={button_effects.nudge(-4, 0)}
                        className="w-16 h-10"
                        onClick={on_close}
                        title="Back"
                    >
                        <ArrowLeft className="size-4.5" />
                    </Button>
                </div>
            </div>
        </FullscreenSheet>
    )
}

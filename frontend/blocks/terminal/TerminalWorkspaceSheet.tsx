"use client"

import { X, ArrowLeft, RefreshCw, Folder, File, FolderUp } from "lucide-react"
import { useController } from "@/components/hooks"
import { Badge, Button, button_effects, EmptyState, FullscreenSheet, List, ListRow, Text } from "@/components"
import { pty_controller } from "@/core/controllers/pty_controller"
import { format_entry_size } from "@/core/workspace"

export interface TerminalWorkspaceSheetProps {
    open: boolean
    on_close: () => void
}

export function TerminalWorkspaceSheet({ open, on_close }: TerminalWorkspaceSheetProps) {
    const pty_state = useController(pty_controller, {
        events: ["change", "ready", "exit"]
    })

    return (
        <FullscreenSheet open={open} on_close={on_close} duration={250} safe_inset>
            <div className="flex flex-col w-full h-full">
                {/* Header */}
                <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-3 flex items-center justify-between border-b border-ui-separator shrink-0">
                    <div className="flex items-center gap-2">
                        <Folder className="size-5 text-foreground shrink-0" />
                        <Text variant="headline" mono>
                            Workspace Explorer
                        </Text>
                        <Badge tone="subtle" shape="pill" mono className="px-2 text-[11px]">
                            {pty_state.dir_entries.length} Items
                        </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            variant="ghost"
                            size="icon"
                            shape="none"
                            motion="rubber"
                            click_effect={button_effects.spin(360)}
                            onClick={() => void pty_controller.load_directory()}
                            disabled={pty_state.is_loading_dir}
                            title="Refresh directory"
                            className="rounded-lg"
                        >
                            <RefreshCw className={`size-4 ${pty_state.is_loading_dir ? "animate-spin" : ""}`} />
                        </Button>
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
                </div>

                {/* Current Path Bar */}
                <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-3 pb-2 shrink-0">
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-ui-fill-subtle font-mono text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                            <Button
                                variant="ghost"
                                size="xs"
                                shape="none"
                                motion="rubber"
                                click_effect={button_effects.nudge(0, -4)}
                                onClick={() => void pty_controller.navigate_parent_directory()}
                                disabled={pty_state.is_loading_dir || !pty_state.dir_path || pty_state.dir_path === "/"}
                                title="Parent directory (..)"
                                className="shrink-0 rounded-lg bg-background/70 hover:bg-background text-ui-label text-[11px] font-mono"
                            >
                                <span className="inline-flex items-center gap-1">
                                    <FolderUp className="size-3.5" />
                                    <span>..</span>
                                </span>
                            </Button>
                            <Text
                                variant="caption"
                                weight="medium"
                                mono
                                truncate
                                className="select-text"
                                title={pty_state.dir_path ?? pty_state.cwd ?? "/"}
                            >
                                {pty_state.dir_path ?? pty_state.cwd ?? "/"}
                            </Text>
                        </div>

                        {pty_state.status === "connected" &&
                            pty_state.dir_path &&
                            pty_state.dir_path !== pty_state.cwd && (
                                <Button
                                    variant="primary"
                                    size="xs"
                                    shape="none"
                                    onClick={() => {
                                        if (pty_state.dir_path) {
                                            pty_controller.cd_to_directory(pty_state.dir_path)
                                            on_close()
                                        }
                                    }}
                                    className="shrink-0 rounded-lg font-mono"
                                >
                                    cd Here
                                </Button>
                            )}
                    </div>
                </div>

                {/* Directory Entries List */}
                <div className="flex-1 min-h-0 w-full overflow-y-auto overscroll-contain no-scrollbar">
                    <div className="w-full max-w-2xl mx-auto px-2 sm:px-4 py-2 font-mono text-xs">
                        {pty_state.dir_error ? (
                            <EmptyState title={pty_state.dir_error} className="font-mono" />
                        ) : pty_state.is_loading_dir && pty_state.dir_entries.length === 0 ? (
                            <EmptyState title="Loading directory contents..." glow className="font-mono" />
                        ) : pty_state.dir_entries.length === 0 ? (
                            <EmptyState title="Directory is empty." className="font-mono" />
                        ) : (
                            <List inset={false}>
                                {pty_state.dir_entries.map((entry) => (
                                    <ListRow
                                        key={entry.path}
                                        size="sm"
                                        variant="plain"
                                        on_click={
                                            entry.is_directory
                                                ? () => void pty_controller.load_directory(entry.path)
                                                : undefined
                                        }
                                        leading={
                                            entry.is_directory ? (
                                                <Folder className="size-4 text-foreground" />
                                            ) : (
                                                <File className="size-4 text-ui-label-secondary" />
                                            )
                                        }
                                        title={
                                            <Text
                                                variant="caption"
                                                weight={entry.is_directory ? "semibold" : "normal"}
                                                tone="inherit"
                                                mono
                                                className={entry.is_directory ? undefined : "text-foreground/90"}
                                            >
                                                {entry.name}
                                                {entry.is_directory ? "/" : ""}
                                            </Text>
                                        }
                                        subtitle={
                                            <Text
                                                variant="footnote"
                                                tone="inherit"
                                                mono
                                                className="inline-flex items-center gap-2 text-[10px]"
                                            >
                                                <span>{entry.permissions}</span>
                                                <span>•</span>
                                                <span>{entry.mtime_label}</span>
                                                {!entry.is_directory && (
                                                    <>
                                                        <span>•</span>
                                                        <span>{format_entry_size(entry.size)}</span>
                                                    </>
                                                )}
                                            </Text>
                                        }
                                        trailing={
                                            entry.is_directory && pty_state.status === "connected" ? (
                                                <Button
                                                    variant="ghost"
                                                    size="xs"
                                                    shape="none"
                                                    onClick={() => {
                                                        pty_controller.cd_to_directory(entry.path)
                                                        on_close()
                                                    }}
                                                    title={`cd into ${entry.name}`}
                                                    className="shrink-0 rounded-lg bg-ui-fill-subtle hover:bg-foreground! hover:text-background font-mono"
                                                >
                                                    cd
                                                </Button>
                                            ) : undefined
                                        }
                                    />
                                ))}
                            </List>
                        )}
                    </div>
                </div>

                {/* Footer */}
                <Text
                    as="div"
                    variant="footnote"
                    tone="secondary"
                    mono
                    truncate
                    className="w-full max-w-2xl mx-auto px-2 sm:px-4 pt-2 shrink-0"
                >
                    Terminal CWD: {pty_state.cwd ?? "Not connected"}
                </Text>

                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 my-2 shrink-0">
                    <div />
                    {pty_state.cwd && pty_state.dir_path && pty_state.dir_path !== pty_state.cwd ? (
                        <Button
                            variant="outline"
                            shape="pill"
                            motion="glass"
                            className="px-5 h-10 font-mono text-xs font-medium"
                            onClick={() => void pty_controller.load_directory(pty_state.cwd ?? undefined)}
                        >
                            Reset to Terminal CWD
                        </Button>
                    ) : (
                        <div />
                    )}
                    <Button
                        variant="outline"
                        shape="pill"
                        motion="glass"
                        click_effect={button_effects.nudge(-4, 0)}
                        className="justify-self-end w-16 h-10"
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

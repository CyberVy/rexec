import { ShortcutController, type ShortcutState } from "./shortcut_controller"

export type PtyShortcutKind = "command" | "key"

export interface PtyShortcut {
    id: string
    label: string
    payload: string
    kind: PtyShortcutKind
}

export type PtyShortcutState = ShortcutState<PtyShortcut>

export interface PtyShortcutDraft {
    label: string
    payload: string
    kind: PtyShortcutKind
}

const PTY_SHORTCUT_SEED: PtyShortcut[] = [
    { id: "pty_ls", label: "ls", payload: "ls", kind: "command" },
    { id: "pty_pwd", label: "pwd", payload: "pwd", kind: "command" },
    { id: "pty_quit", label: "q", payload: "q", kind: "key" }
]

function normalize_pty_draft(
    draft: PtyShortcutDraft
): { label: string; payload: string; kind: PtyShortcutKind } | null {
    const payload = draft.kind === "key" ? draft.payload : draft.payload.trim()
    if (!payload) return null
    const label = draft.label.trim() || payload
    return { label, payload, kind: draft.kind }
}

export const pty_shortcut_controller = new ShortcutController<PtyShortcut, PtyShortcutDraft>({
    storage_name: "rexec_pty_shortcuts",
    id_prefix: "pty",
    seed: PTY_SHORTCUT_SEED,
    normalize: normalize_pty_draft
})

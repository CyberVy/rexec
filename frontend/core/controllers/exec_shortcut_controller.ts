import { ShortcutController, type ShortcutState } from "./shortcut_controller"

export interface ExecShortcut {
    id: string
    label: string
    command: string
}

export type ExecShortcutState = ShortcutState<ExecShortcut>

export interface ExecShortcutDraft {
    label: string
    command: string
}

const EXEC_SHORTCUT_SEED: ExecShortcut[] = [
    {
        id: "exec_git_stat",
        label: "git stat",
        command: "git -c color.ui=always status -s && git -c color.ui=always diff --stat"
    },
    { id: "exec_uname", label: "uname -a", command: "uname -a" },
    { id: "exec_pwd", label: "pwd", command: "pwd" },
    { id: "exec_ls", label: "ls", command: "ls" },
    { id: "exec_nvidia", label: "nvidia-smi", command: "nvidia-smi" },
    { id: "exec_python", label: "python3", command: "python3 --version" },
    { id: "exec_os", label: "os-release", command: "cat /etc/os-release" },
    { id: "exec_df", label: "df -h", command: "df -h" },
    { id: "exec_free", label: "free -m", command: "free -m" },
    { id: "exec_ip", label: "public ip", command: "curl https://4.ident.me -s" },
    { id: "exec_ipinfo", label: "ipinfo", command: "curl https://ipinfo.io -s" }
]

function normalize_exec_draft(draft: ExecShortcutDraft): { label: string; command: string } | null {
    const command = draft.command.trim()
    if (!command) return null
    const label = draft.label.trim() || command
    return { label, command }
}

export const exec_shortcut_controller = new ShortcutController<ExecShortcut, ExecShortcutDraft>({
    storage_name: "rexec_exec_shortcuts",
    id_prefix: "exec",
    seed: EXEC_SHORTCUT_SEED,
    normalize: normalize_exec_draft
})

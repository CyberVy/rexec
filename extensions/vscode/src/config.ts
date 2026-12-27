import * as vscode from "vscode"

const DEFAULT_REFRESH_INTERVAL_SEC = 15

export function get_refresh_interval_sec(): number {
    const ws_config = vscode.workspace.getConfiguration("rexec")
    return ws_config.get<number>("refreshInterval") || DEFAULT_REFRESH_INTERVAL_SEC
}

export function is_auto_detect_env_enabled(): boolean {
    const ws_config = vscode.workspace.getConfiguration("rexec")
    return ws_config.get<boolean>("autoDetectEnv", true)
}

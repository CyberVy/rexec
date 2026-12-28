import path from "node:path"
import * as vscode from "vscode"
import { is_auto_detect_env_enabled } from "./config"
import { detect_env_from_workspace } from "./env"
import {
    find_project_node_name,
    get_config_path,
    read_node_config,
    validate_node_name,
    write_node_config
} from "./node_config"
import type { RemoteNode } from "./types"

const WORKSPACE_ACTIVE_NODE_KEY = "rexec.active_node_id"
export const WORKSPACE_ENV_NODE_ID = "__workspace_env__"

export class NodeManager implements vscode.Disposable {
    private readonly on_active_change_emitter = new vscode.EventEmitter<RemoteNode | null>()
    public readonly on_did_change_active_node = this.on_active_change_emitter.event
    private readonly disposables: vscode.Disposable[] = []

    public constructor(private readonly context: vscode.ExtensionContext) {
        const config_path = get_config_path()
        const config_watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(path.dirname(config_path)), path.basename(config_path))
        )
        const project_watcher = vscode.workspace.createFileSystemWatcher("**/.rexec")
        const notify_change = () => {
            this.on_active_change_emitter.fire(this.get_active_node())
        }

        config_watcher.onDidChange(notify_change)
        config_watcher.onDidCreate(notify_change)
        config_watcher.onDidDelete(notify_change)
        project_watcher.onDidChange(notify_change)
        project_watcher.onDidCreate(notify_change)
        project_watcher.onDidDelete(notify_change)

        this.disposables.push(config_watcher, project_watcher)
    }

    public get_nodes(): RemoteNode[] {
        const nodes: RemoteNode[] = []
        try {
            const config = read_node_config()
            for (const [name, entry] of Object.entries(config.nodes)) {
                nodes.push({
                    id: name,
                    name,
                    hub_url: entry.hub_url,
                    token: entry.token,
                    source: "config"
                })
            }
        } catch {
            // Fall through when shared config is temporarily malformed
        }

        if (is_auto_detect_env_enabled()) {
            const workspace_roots = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath)
            const env_detected = detect_env_from_workspace(workspace_roots)
            if (env_detected.hub_url && env_detected.token) {
                nodes.push({
                    id: WORKSPACE_ENV_NODE_ID,
                    name: "Workspace (.env)",
                    hub_url: env_detected.hub_url,
                    token: env_detected.token,
                    source: "workspace_env"
                })
            }
        }

        return nodes
    }

    public get_project_node_name(): string | null {
        const workspace_roots = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath)
        for (const root_dir of workspace_roots) {
            const name = find_project_node_name(root_dir)
            if (name) {
                return name
            }
        }
        return null
    }

    public get_active_node(): RemoteNode | null {
        const nodes = this.get_nodes()
        if (nodes.length === 0) {
            return null
        }

        const active_id = this.context.workspaceState.get<string>(WORKSPACE_ACTIVE_NODE_KEY)
        if (active_id) {
            const found = nodes.find((n) => n.id === active_id)
            if (found) {
                return found
            }
        }

        const project_name = this.get_project_node_name()
        if (project_name) {
            const found = nodes.find((n) => n.id === project_name)
            if (found) {
                return found
            }
        }

        try {
            const config = read_node_config()
            if (config.current) {
                const found = nodes.find((n) => n.id === config.current)
                if (found) {
                    return found
                }
            }
        } catch {
            // Ignore malformed config here
        }

        return nodes[0]
    }

    public async set_active_node(node_id: string): Promise<void> {
        await this.context.workspaceState.update(WORKSPACE_ACTIVE_NODE_KEY, node_id)
        this.on_active_change_emitter.fire(this.get_active_node())
    }

    public async add_node(name: string, hub_url: string, token: string): Promise<RemoteNode> {
        const valid_name = validate_node_name(name)
        const trimmed_hub = hub_url.trim()
        const trimmed_token = token.trim()
        const config = read_node_config()
        config.nodes[valid_name] = { hub_url: trimmed_hub, token: trimmed_token }
        if (!config.current) {
            config.current = valid_name
        }
        write_node_config(config)

        await this.set_active_node(valid_name)
        return {
            id: valid_name,
            name: valid_name,
            hub_url: trimmed_hub,
            token: trimmed_token,
            source: "config"
        }
    }

    public async remove_node(node_id: string): Promise<boolean> {
        const config = read_node_config()
        if (!config.nodes[node_id]) {
            return false
        }

        delete config.nodes[node_id]
        if (config.current === node_id) {
            config.current = Object.keys(config.nodes)[0]
        }
        write_node_config(config)

        const active_id = this.context.workspaceState.get<string>(WORKSPACE_ACTIVE_NODE_KEY)
        if (active_id === node_id) {
            const next = this.get_nodes()[0]
            await this.context.workspaceState.update(WORKSPACE_ACTIVE_NODE_KEY, next ? next.id : undefined)
        }
        this.on_active_change_emitter.fire(this.get_active_node())
        return true
    }

    public async update_node(
        node_id: string,
        updates: { name?: string; hub_url?: string; token?: string }
    ): Promise<boolean> {
        const config = read_node_config()
        const existing = config.nodes[node_id]
        if (!existing) {
            return false
        }

        const target_name = updates.name !== undefined ? validate_node_name(updates.name) : node_id
        if (target_name !== node_id && config.nodes[target_name]) {
            throw new Error(`Node '${target_name}' already exists.`)
        }

        const updated_entry = {
            hub_url: updates.hub_url !== undefined ? updates.hub_url.trim() : existing.hub_url,
            token: updates.token !== undefined ? updates.token.trim() : existing.token
        }

        const next_nodes: Record<string, { hub_url: string; token: string }> = {}
        for (const [key, value] of Object.entries(config.nodes)) {
            if (key === node_id) {
                next_nodes[target_name] = updated_entry
            } else {
                next_nodes[key] = value
            }
        }
        config.nodes = next_nodes
        if (config.current === node_id) {
            config.current = target_name
        }
        write_node_config(config)

        const active_id = this.context.workspaceState.get<string>(WORKSPACE_ACTIVE_NODE_KEY)
        if (active_id === node_id && target_name !== node_id) {
            await this.context.workspaceState.update(WORKSPACE_ACTIVE_NODE_KEY, target_name)
        }

        this.on_active_change_emitter.fire(this.get_active_node())
        return true
    }

    public dispose(): void {
        for (const d of this.disposables) {
            d.dispose()
        }
        this.on_active_change_emitter.dispose()
    }
}

import path from "node:path"
import * as vscode from "vscode"
import { is_auto_detect_env_enabled } from "./config"
import { detect_env_from_workspace } from "./env"
import { get_config_path, read_node_config, validate_node_name, write_node_config } from "./node_config"
import type { RemoteNode } from "./types"

export const WORKSPACE_ENV_NODE_ID = "__workspace_env__"

function normalize_endpoint_key(hub_url: string, token: string): string {
    return `${hub_url.trim().replace(/\/+$/, "")}|${token.trim()}`
}

export class NodeManager implements vscode.Disposable {
    private readonly on_nodes_change_emitter = new vscode.EventEmitter<RemoteNode[]>()
    public readonly on_did_change_nodes = this.on_nodes_change_emitter.event
    private readonly disposables: vscode.Disposable[] = []

    public constructor() {
        const config_path = get_config_path()
        const config_watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(path.dirname(config_path)), path.basename(config_path))
        )
        const notify_change = () => {
            this.notify_external_change()
        }

        config_watcher.onDidChange(notify_change)
        config_watcher.onDidCreate(notify_change)
        config_watcher.onDidDelete(notify_change)

        this.disposables.push(config_watcher)
    }

    public notify_external_change(): void {
        this.on_nodes_change_emitter.fire(this.get_nodes())
    }

    public get_nodes(): RemoteNode[] {
        const nodes: RemoteNode[] = []
        const seen_endpoints = new Set<string>()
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
                seen_endpoints.add(normalize_endpoint_key(entry.hub_url, entry.token))
            }
        } catch {
            // Fall through when shared config is temporarily malformed
        }

        if (is_auto_detect_env_enabled()) {
            const workspace_roots = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath)
            const env_detected = detect_env_from_workspace(workspace_roots)
            if (env_detected.hub_url && env_detected.token) {
                const env_key = normalize_endpoint_key(env_detected.hub_url, env_detected.token)
                if (!seen_endpoints.has(env_key)) {
                    nodes.push({
                        id: WORKSPACE_ENV_NODE_ID,
                        name: "Workspace (.env)",
                        hub_url: env_detected.hub_url,
                        token: env_detected.token,
                        source: "workspace_env"
                    })
                }
            }
        }

        return nodes
    }

    public get_node(node_id: string): RemoteNode | undefined {
        return this.get_nodes().find((node) => node.id === node_id)
    }

    public async add_node(name: string, hub_url: string, token: string): Promise<RemoteNode> {
        const valid_name = validate_node_name(name)
        const trimmed_hub = hub_url.trim()
        const trimmed_token = token.trim()
        const config = read_node_config()
        if (config.nodes[valid_name]) {
            throw new Error(`Node '${valid_name}' already exists.`)
        }
        config.nodes[valid_name] = { hub_url: trimmed_hub, token: trimmed_token }
        if (!config.default) {
            config.default = valid_name
        }
        write_node_config(config)

        this.notify_external_change()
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
        if (config.default === node_id) {
            config.default = Object.keys(config.nodes)[0]
        }
        write_node_config(config)

        this.notify_external_change()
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
        if (config.default === node_id) {
            config.default = target_name
        }
        write_node_config(config)

        this.notify_external_change()
        return true
    }

    public dispose(): void {
        for (const d of this.disposables) {
            d.dispose()
        }
        this.on_nodes_change_emitter.dispose()
    }
}

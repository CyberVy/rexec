import * as vscode from "vscode"
import type { ClusterManager } from "./cluster_manager"
import { count_running_tasks, summarize_node_status } from "./format"
import type { NodeSnapshot, NodeTreeItemData } from "./types"

interface MessageNode {
    kind: "message"
    label: string
    icon: string
    description?: string
    command?: vscode.Command
}

type NodesTreeNode = NodeTreeItemData | MessageNode

function node_icon(snapshot: NodeSnapshot): vscode.ThemeIcon {
    switch (snapshot.health.status) {
        case "connected": {
            const running = count_running_tasks(snapshot)
            if (running > 0) {
                return new vscode.ThemeIcon("sync~spin", new vscode.ThemeColor("testing.iconPassed"))
            }
            return new vscode.ThemeIcon("vm-active", new vscode.ThemeColor("testing.iconPassed"))
        }
        case "checking":
            return new vscode.ThemeIcon("sync~spin")
        case "disconnected":
            return new vscode.ThemeIcon("vm-outline", new vscode.ThemeColor("disabledForeground"))
        case "error":
            return new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"))
    }
}

function node_context_value(snapshot: NodeSnapshot): string {
    const online_part = snapshot.health.status === "connected" ? "online" : "offline"
    const source_part = snapshot.node.source === "config" ? "config" : "env"
    return `rexec.node.${online_part}.${source_part}`
}

function build_node_tooltip(snapshot: NodeSnapshot): vscode.MarkdownString {
    const md = new vscode.MarkdownString("", true)
    md.supportThemeIcons = true
    md.appendMarkdown(`### ${snapshot.node.name}\n\n`)

    switch (snapshot.health.status) {
        case "connected":
            md.appendMarkdown(`- **Status**: $(pass-filled) Online\n`)
            if (snapshot.health.node_id) {
                md.appendMarkdown(`- **Agent ID**: \`${snapshot.health.node_id}\`\n`)
            }
            md.appendMarkdown(`- **Running Tasks**: \`${count_running_tasks(snapshot)}\`\n`)
            break
        case "checking":
            md.appendMarkdown(`- **Status**: $(sync~spin) Checking...\n`)
            break
        case "disconnected":
            md.appendMarkdown(`- **Status**: $(warning) Offline (no agent connected)\n`)
            break
        case "error":
            md.appendMarkdown(`- **Status**: $(error) ${snapshot.health.error_message || "Connection error"}\n`)
            break
    }

    if (snapshot.metrics) {
        md.appendMarkdown(`- **System**: \`${snapshot.metrics.platform}\`\n`)
    }

    md.appendMarkdown(`- **Hub**: \`${snapshot.node.hub_url}\`\n`)
    md.appendMarkdown(`- **Source**: ${snapshot.node.source === "config" ? "config.json" : "workspace .env"}\n`)
    return md
}

export class NodesTreeProvider implements vscode.TreeDataProvider<NodesTreeNode>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<void>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscription: vscode.Disposable

    public constructor(private readonly cluster: ClusterManager) {
        this.subscription = this.cluster.on_did_change((event) => {
            if (event.scopes.has("nodes") || event.scopes.has("health")) {
                this.change_emitter.fire()
            }
        })
    }

    public getChildren(): NodesTreeNode[] {
        const snapshots = this.cluster.get_snapshots()
        if (snapshots.length === 0) {
            return [
                {
                    kind: "message",
                    label: "No remote nodes configured",
                    description: "Add a node",
                    icon: "add",
                    command: { command: "rexec.addNode", title: "Add Remote Node" }
                }
            ]
        }

        return snapshots.map((snapshot): NodeTreeItemData => ({ kind: "node", node: snapshot.node }))
    }

    public getTreeItem(element: NodesTreeNode): vscode.TreeItem {
        if (element.kind === "message") {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
            item.description = element.description
            item.iconPath = new vscode.ThemeIcon(element.icon)
            item.command = element.command
            return item
        }

        const snapshot = this.cluster.get_snapshot(element.node.id)
        const item = new vscode.TreeItem(element.node.name, vscode.TreeItemCollapsibleState.None)
        item.id = `node:${element.node.id}`
        if (snapshot) {
            item.description = summarize_node_status(snapshot)
            item.iconPath = node_icon(snapshot)
            item.contextValue = node_context_value(snapshot)
        } else {
            item.iconPath = new vscode.ThemeIcon("vm-outline")
            item.contextValue = `rexec.node.offline.${element.node.source === "config" ? "config" : "env"}`
        }
        return item
    }

    public resolveTreeItem(item: vscode.TreeItem, element: NodesTreeNode): vscode.TreeItem {
        if (element.kind === "node") {
            const snapshot = this.cluster.get_snapshot(element.node.id)
            if (snapshot) {
                item.tooltip = build_node_tooltip(snapshot)
            }
        }
        return item
    }

    public dispose(): void {
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

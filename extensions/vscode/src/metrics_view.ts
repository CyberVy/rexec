import * as vscode from "vscode"
import type { NodeMetrics } from "@caller/sdk"
import type { ClusterManager } from "./cluster_manager"
import { format_bytes, format_duration, format_ratio, summarize_metrics, usage_percent } from "./format"
import type { NodeSnapshot } from "./types"

interface ResourceGroupNode {
    kind: "group"
    node_id: string
}

interface ResourceLeafNode {
    kind: "leaf"
    id: string
    label: string
    description: string
    icon: string
    percent?: number
    tooltip?: string
    command?: vscode.Command
}

type ResourceTreeNode = ResourceGroupNode | ResourceLeafNode

function usage_color(percent: number | undefined): vscode.ThemeColor | undefined {
    if (percent === undefined) {
        return undefined
    }
    if (percent >= 90) {
        return new vscode.ThemeColor("charts.red")
    }
    if (percent >= 75) {
        return new vscode.ThemeColor("charts.yellow")
    }
    return undefined
}

function capacity_text(used: number, total: number): string {
    return `${format_bytes(used)} / ${format_bytes(total)} (${format_ratio(used, total)})`
}

function build_metric_leaves(node_id: string, metrics: NodeMetrics): ResourceLeafNode[] {
    const items: ResourceLeafNode[] = []

    let cpu_text = `${Math.round(metrics.cpu.usage_percent)}% · ${metrics.cpu.cores} cores`
    if (metrics.cpu.load_avg) {
        cpu_text += ` · load ${metrics.cpu.load_avg.map((value) => value.toFixed(2)).join(" / ")}`
    }
    items.push({
        kind: "leaf",
        id: `res:${node_id}:cpu`,
        label: "CPU",
        description: cpu_text,
        icon: "pulse",
        percent: metrics.cpu.usage_percent
    })

    const memory = metrics.memory
    items.push({
        kind: "leaf",
        id: `res:${node_id}:memory`,
        label: "Memory",
        description: capacity_text(memory.used_bytes, memory.total_bytes),
        icon: "server",
        percent: usage_percent(memory.used_bytes, memory.total_bytes)
    })

    for (const gpu of metrics.gpus) {
        let gpu_text = `${Math.round(gpu.utilization_percent)}% · VRAM ${capacity_text(gpu.memory_used_bytes, gpu.memory_total_bytes)}`
        if (gpu.temperature_celsius !== undefined) {
            gpu_text += ` · ${gpu.temperature_celsius}°C`
        }
        items.push({
            kind: "leaf",
            id: `res:${node_id}:gpu:${gpu.index}`,
            label: `GPU ${gpu.index}: ${gpu.name}`,
            description: gpu_text,
            icon: "chip",
            percent: Math.max(gpu.utilization_percent, usage_percent(gpu.memory_used_bytes, gpu.memory_total_bytes))
        })
    }

    for (const disk of metrics.disks) {
        items.push({
            kind: "leaf",
            id: `res:${node_id}:disk:${disk.mount}`,
            label: `Disk ${disk.mount}`,
            description: capacity_text(disk.used_bytes, disk.total_bytes),
            icon: "database",
            percent: usage_percent(disk.used_bytes, disk.total_bytes)
        })
    }

    return items
}

function build_group_tooltip(snapshot: NodeSnapshot): vscode.MarkdownString {
    const md = new vscode.MarkdownString("", true)
    md.appendMarkdown(`**${snapshot.node.name}**\n\n`)
    if (snapshot.metrics) {
        md.appendMarkdown(`- **System**: \`${snapshot.metrics.platform}\`\n`)
        md.appendMarkdown(`- **Uptime**: ${format_duration(snapshot.metrics.uptime_sec * 1000)}\n`)
        if (snapshot.metrics.gpus.length === 0) {
            md.appendMarkdown(`- **GPU**: none detected\n`)
        }
    }
    if (snapshot.health.node_id) {
        md.appendMarkdown(`- **Agent ID**: \`${snapshot.health.node_id}\`\n`)
    }
    if (snapshot.metrics_updated_at > 0) {
        md.appendMarkdown(`- **Updated**: ${new Date(snapshot.metrics_updated_at).toLocaleTimeString()}\n`)
    }
    return md
}

export class MetricsTreeProvider implements vscode.TreeDataProvider<ResourceTreeNode>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<void>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscription: vscode.Disposable

    public constructor(private readonly cluster: ClusterManager) {
        this.subscription = this.cluster.on_did_change(() => this.change_emitter.fire())
    }

    public getChildren(element?: ResourceTreeNode): ResourceTreeNode[] {
        if (!element) {
            const summary = this.cluster.get_summary()
            if (summary.total_nodes === 0) {
                return [
                    {
                        kind: "leaf",
                        id: "res:empty:unconfigured",
                        label: "No remote nodes configured",
                        description: "Add a node",
                        icon: "add",
                        command: { command: "rexec.addNode", title: "Add Remote Node" }
                    }
                ]
            }

            const online = this.cluster.get_online_snapshots()
            if (online.length === 0) {
                if (summary.checking_nodes > 0) {
                    return [
                        {
                            kind: "leaf",
                            id: "res:empty:checking",
                            label: "Checking nodes...",
                            description: "",
                            icon: "sync~spin"
                        }
                    ]
                }
                return [
                    {
                        kind: "leaf",
                        id: "res:empty:offline",
                        label: "No online nodes",
                        description: "Start an agent to view resources",
                        icon: "vm-outline"
                    }
                ]
            }

            return online.map((snapshot): ResourceGroupNode => ({ kind: "group", node_id: snapshot.node.id }))
        }

        if (element.kind !== "group") {
            return []
        }

        const snapshot = this.cluster.get_snapshot(element.node_id)
        if (!snapshot) {
            return []
        }
        if (snapshot.metrics) {
            return build_metric_leaves(snapshot.node.id, snapshot.metrics)
        }
        if (snapshot.metrics_error) {
            return [
                {
                    kind: "leaf",
                    id: `res:${snapshot.node.id}:error`,
                    label: "Unable to load resources",
                    description: snapshot.metrics_error,
                    icon: "error",
                    tooltip: snapshot.metrics_error
                }
            ]
        }
        return [
            {
                kind: "leaf",
                id: `res:${snapshot.node.id}:loading`,
                label: "Loading resources...",
                description: "",
                icon: "sync~spin"
            }
        ]
    }

    public getTreeItem(element: ResourceTreeNode): vscode.TreeItem {
        if (element.kind === "leaf") {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
            item.id = element.id
            item.description = element.description
            item.tooltip = element.tooltip ?? `${element.label}: ${element.description}`
            item.iconPath = new vscode.ThemeIcon(element.icon, usage_color(element.percent))
            item.command = element.command
            return item
        }

        const snapshot = this.cluster.get_snapshot(element.node_id)
        const label = snapshot ? snapshot.node.name : element.node_id
        const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded)
        item.id = `res:${element.node_id}`
        item.iconPath = new vscode.ThemeIcon("vm-active", new vscode.ThemeColor("testing.iconPassed"))
        if (snapshot) {
            item.description = snapshot.metrics
                ? summarize_metrics(snapshot.metrics)
                : snapshot.metrics_error
                  ? "error"
                  : "loading..."
            item.tooltip = build_group_tooltip(snapshot)
        }
        return item
    }

    public dispose(): void {
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

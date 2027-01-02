import * as vscode from "vscode"
import type { NodeMetrics } from "@caller/sdk"
import type { ClusterManager } from "./cluster_manager"
import { format_bytes, format_duration, format_ratio, summarize_metrics, usage_percent } from "./format"
import type { NodeSnapshot, RemoteNode } from "./types"

interface MessageNode {
    kind: "message"
    id: string
    label: string
    icon: string
    description?: string
    command?: vscode.Command
}

interface MetricGroupNode {
    kind: "metric_group"
    node: RemoteNode
}

interface MetricRowNode {
    kind: "metric_row"
    id: string
    label: string
    description: string
    icon: vscode.ThemeIcon
}

type MetricsTreeNode = MetricGroupNode | MetricRowNode | MessageNode

function clamp_percent(percent: number): number {
    if (!Number.isFinite(percent)) {
        return 0
    }
    return Math.max(0, Math.min(100, percent))
}

function usage_color(percent: number): vscode.ThemeColor | undefined {
    if (percent >= 90) {
        return new vscode.ThemeColor("charts.red")
    }
    if (percent >= 75) {
        return new vscode.ThemeColor("charts.yellow")
    }
    return undefined
}

function build_metric_rows(snapshot: NodeSnapshot, metrics: NodeMetrics): MetricRowNode[] {
    const node_id = snapshot.node.id
    const rows: MetricRowNode[] = []

    const sys_parts = [metrics.platform]
    if (metrics.uptime_sec >= 0) {
        sys_parts.push(`up ${format_duration(metrics.uptime_sec * 1000)}`)
    }
    rows.push({
        kind: "metric_row",
        id: `metrics:${node_id}:system`,
        label: "System",
        description: sys_parts.join(" · "),
        icon: new vscode.ThemeIcon("info")
    })

    const cpu_pct = clamp_percent(metrics.cpu.usage_percent)
    const cpu_parts = [`${Math.round(cpu_pct)}%`, `${metrics.cpu.cores} cores`]
    if (metrics.cpu.load_avg) {
        cpu_parts.push(`load ${metrics.cpu.load_avg.map((v) => v.toFixed(2)).join(" / ")}`)
    }
    rows.push({
        kind: "metric_row",
        id: `metrics:${node_id}:cpu`,
        label: "CPU",
        description: cpu_parts.join(" · "),
        icon: new vscode.ThemeIcon("pulse", usage_color(cpu_pct))
    })

    const mem = metrics.memory
    const mem_pct = clamp_percent(usage_percent(mem.used_bytes, mem.total_bytes))
    const mem_ratio = format_ratio(mem.used_bytes, mem.total_bytes)
    rows.push({
        kind: "metric_row",
        id: `metrics:${node_id}:memory`,
        label: "Memory",
        description: `${mem_ratio} · ${format_bytes(mem.used_bytes)} / ${format_bytes(mem.total_bytes)}`,
        icon: new vscode.ThemeIcon("layers", usage_color(mem_pct))
    })

    for (const gpu of metrics.gpus) {
        const gpu_util = clamp_percent(gpu.utilization_percent)
        const vram_pct = clamp_percent(usage_percent(gpu.memory_used_bytes, gpu.memory_total_bytes))
        const vram_ratio = format_ratio(gpu.memory_used_bytes, gpu.memory_total_bytes)
        const peak = Math.max(gpu_util, vram_pct)
        const gpu_parts = [
            `${Math.round(gpu_util)}%`,
            `VRAM ${format_bytes(gpu.memory_used_bytes)} / ${format_bytes(gpu.memory_total_bytes)} (${vram_ratio})`
        ]
        if (gpu.temperature_celsius !== undefined) {
            gpu_parts.push(`${gpu.temperature_celsius}°C`)
        }
        gpu_parts.push(gpu.name)

        rows.push({
            kind: "metric_row",
            id: `metrics:${node_id}:gpu:${gpu.index}`,
            label: `GPU ${gpu.index}`,
            description: gpu_parts.join(" · "),
            icon: new vscode.ThemeIcon("circuit-board", usage_color(peak))
        })
    }

    for (const disk of metrics.disks) {
        const disk_pct = clamp_percent(usage_percent(disk.used_bytes, disk.total_bytes))
        const disk_ratio = format_ratio(disk.used_bytes, disk.total_bytes)
        rows.push({
            kind: "metric_row",
            id: `metrics:${node_id}:disk:${disk.mount}`,
            label: `Disk ${disk.mount}`,
            description: `${disk_ratio} · ${format_bytes(disk.used_bytes)} / ${format_bytes(disk.total_bytes)}`,
            icon: new vscode.ThemeIcon("database", usage_color(disk_pct))
        })
    }

    return rows
}

export class MetricsTreeProvider implements vscode.TreeDataProvider<MetricsTreeNode>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<MetricsTreeNode | undefined>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscription: vscode.Disposable
    private readonly group_nodes = new Map<string, MetricGroupNode>()
    private last_root_key = ""

    public constructor(private readonly cluster: ClusterManager) {
        this.subscription = this.cluster.on_did_change((event) => {
            if (!event.scopes.has("nodes") && !event.scopes.has("health") && !event.scopes.has("metrics")) {
                return
            }
            const next_root_key = this.compute_root_key()
            if (event.scopes.has("nodes") || next_root_key !== this.last_root_key) {
                this.change_emitter.fire(undefined)
                return
            }
            if (event.scopes.has("metrics") || event.scopes.has("health")) {
                if (event.node_ids.size === 0) {
                    this.change_emitter.fire(undefined)
                    return
                }
                for (const node_id of event.node_ids) {
                    const group = this.group_nodes.get(node_id)
                    if (group) {
                        this.change_emitter.fire(group)
                    }
                }
            }
        })
    }

    private compute_root_key(): string {
        const summary = this.cluster.get_summary()
        if (summary.total_nodes === 0) {
            return "empty:unconfigured"
        }
        const online = this.cluster.get_online_snapshots()
        if (online.length === 0) {
            return summary.checking_nodes > 0 ? "empty:checking" : "empty:offline"
        }
        return online.map((snap) => snap.node.id).join("\0")
    }

    public getChildren(element?: MetricsTreeNode): MetricsTreeNode[] {
        if (!element) {
            this.last_root_key = this.compute_root_key()
            const summary = this.cluster.get_summary()
            if (summary.total_nodes === 0) {
                this.group_nodes.clear()
                return [
                    {
                        kind: "message",
                        id: "metrics:empty:unconfigured",
                        label: "No remote nodes configured",
                        description: "Add a node",
                        icon: "add",
                        command: { command: "rexec.addNode", title: "Add Remote Node" }
                    }
                ]
            }

            const online = this.cluster.get_online_snapshots()
            if (online.length === 0) {
                this.group_nodes.clear()
                if (summary.checking_nodes > 0) {
                    return [
                        {
                            kind: "message",
                            id: "metrics:empty:checking",
                            label: "Checking nodes...",
                            icon: "sync~spin"
                        }
                    ]
                }
                return [
                    {
                        kind: "message",
                        id: "metrics:empty:offline",
                        label: "No online nodes",
                        description: "Start an agent to view metrics",
                        icon: "vm-outline"
                    }
                ]
            }

            const online_ids = new Set(online.map((snap) => snap.node.id))
            for (const existing_id of Array.from(this.group_nodes.keys())) {
                if (!online_ids.has(existing_id)) {
                    this.group_nodes.delete(existing_id)
                }
            }

            return online.map((snap): MetricGroupNode => {
                let group = this.group_nodes.get(snap.node.id)
                if (!group) {
                    group = { kind: "metric_group", node: snap.node }
                    this.group_nodes.set(snap.node.id, group)
                } else {
                    group.node = snap.node
                }
                return group
            })
        }

        if (element.kind !== "metric_group") {
            return []
        }

        const snapshot = this.cluster.get_snapshot(element.node.id)
        if (!snapshot) {
            return []
        }

        if (snapshot.metrics) {
            return build_metric_rows(snapshot, snapshot.metrics)
        }

        if (snapshot.metrics_error) {
            return [
                {
                    kind: "message",
                    id: `metrics:${snapshot.node.id}:error`,
                    label: "Unable to load metrics",
                    description: snapshot.metrics_error,
                    icon: "error"
                }
            ]
        }

        return [
            {
                kind: "message",
                id: `metrics:${snapshot.node.id}:loading`,
                label: "Loading metrics...",
                icon: "sync~spin"
            }
        ]
    }

    public getTreeItem(element: MetricsTreeNode): vscode.TreeItem {
        if (element.kind === "message") {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
            item.id = element.id
            item.description = element.description
            item.iconPath = new vscode.ThemeIcon(element.icon)
            item.command = element.command
            return item
        }

        if (element.kind === "metric_group") {
            const snapshot = this.cluster.get_snapshot(element.node.id)
            const item = new vscode.TreeItem(element.node.name, vscode.TreeItemCollapsibleState.Expanded)
            item.id = `metrics:${element.node.id}`
            if (snapshot?.metrics) {
                item.description = summarize_metrics(snapshot.metrics)
                item.iconPath = new vscode.ThemeIcon("vm-active", new vscode.ThemeColor("testing.iconPassed"))
            } else if (snapshot?.metrics_error) {
                item.description = "error"
                item.iconPath = new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"))
            } else {
                item.description = "loading..."
                item.iconPath = new vscode.ThemeIcon("sync~spin")
            }
            return item
        }

        const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
        item.id = element.id
        item.description = element.description
        item.iconPath = element.icon
        return item
    }

    public dispose(): void {
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

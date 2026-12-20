import * as vscode from "vscode"
import type { NodeMetrics } from "@caller/sdk"
import { format_bytes, format_duration, format_ratio, usage_percent } from "./format"
import type { MetricsManager } from "./metrics_manager"
import type { ServerManager } from "./server_manager"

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

function make_item(label: string, description: string, icon: string, percent?: number): vscode.TreeItem {
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None)
    item.description = description
    item.tooltip = `${label}: ${description}`
    item.iconPath = new vscode.ThemeIcon(icon, usage_color(percent))
    return item
}

function capacity_text(used: number, total: number): string {
    return `${format_bytes(used)} / ${format_bytes(total)} (${format_ratio(used, total)})`
}

function build_items(metrics: NodeMetrics): vscode.TreeItem[] {
    const items: vscode.TreeItem[] = []

    let cpu_text = `${Math.round(metrics.cpu.usage_percent)}% · ${metrics.cpu.cores} cores`
    if (metrics.cpu.load_avg) {
        cpu_text += ` · load ${metrics.cpu.load_avg.map((value) => value.toFixed(2)).join(" / ")}`
    }
    items.push(make_item("CPU", cpu_text, "pulse", metrics.cpu.usage_percent))

    const memory = metrics.memory
    items.push(
        make_item(
            "Memory",
            capacity_text(memory.used_bytes, memory.total_bytes),
            "server",
            usage_percent(memory.used_bytes, memory.total_bytes)
        )
    )

    for (const disk of metrics.disks) {
        items.push(
            make_item(
                `Disk ${disk.mount}`,
                capacity_text(disk.used_bytes, disk.total_bytes),
                "database",
                usage_percent(disk.used_bytes, disk.total_bytes)
            )
        )
    }

    if (metrics.gpus.length === 0) {
        items.push(make_item("GPU", "none detected", "chip"))
    }
    for (const gpu of metrics.gpus) {
        let gpu_text = `${Math.round(gpu.utilization_percent)}% · VRAM ${capacity_text(gpu.memory_used_bytes, gpu.memory_total_bytes)}`
        if (gpu.temperature_celsius !== undefined) {
            gpu_text += ` · ${gpu.temperature_celsius}°C`
        }
        items.push(make_item(`GPU ${gpu.index}: ${gpu.name}`, gpu_text, "chip", gpu.utilization_percent))
    }

    items.push(make_item("System", `${metrics.platform} · up ${format_duration(metrics.uptime_sec * 1000)}`, "info"))
    return items
}

export class MetricsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<void>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscriptions: vscode.Disposable[]

    public constructor(
        private readonly metrics_manager: MetricsManager,
        private readonly server_manager: ServerManager
    ) {
        this.subscriptions = [
            this.metrics_manager.on_did_change(() => this.change_emitter.fire()),
            this.server_manager.on_did_change_active_server(() => this.change_emitter.fire())
        ]
    }

    public getTreeItem(item: vscode.TreeItem): vscode.TreeItem {
        return item
    }

    public getChildren(): vscode.TreeItem[] {
        if (!this.server_manager.get_active_server()) {
            const item = make_item("No remote server selected", "Add a server", "info")
            item.command = { command: "rexec.addServer", title: "Add Remote Server" }
            return [item]
        }

        const error = this.metrics_manager.get_error()
        if (error) {
            const item = make_item("Unable to load resources", error, "error")
            item.tooltip = error
            return [item]
        }

        const metrics = this.metrics_manager.get_metrics()
        if (!metrics) {
            return [make_item("Loading resources...", "", "sync~spin")]
        }
        return build_items(metrics)
    }

    public dispose(): void {
        for (const subscription of this.subscriptions) {
            subscription.dispose()
        }
        this.change_emitter.dispose()
    }
}

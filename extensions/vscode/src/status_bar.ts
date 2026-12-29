import * as vscode from "vscode"
import type { ClusterManager } from "./cluster_manager"
import { summarize_node_snapshot } from "./format"
import type { ForwardManager } from "./forward_manager"
import type { NodeSnapshot, PortForwardInfo } from "./types"

function status_icon_markdown(snapshot: NodeSnapshot): string {
    switch (snapshot.health.status) {
        case "connected":
            return "$(pass-filled)"
        case "checking":
            return "$(sync~spin)"
        case "disconnected":
            return "$(circle-outline)"
        case "error":
            return "$(error)"
    }
}

function command_uri(command: string, arg?: unknown): string {
    if (arg === undefined) {
        return `command:${command}`
    }
    return `command:${command}?${encodeURIComponent(JSON.stringify([arg]))}`
}

export class StatusBarController implements vscode.Disposable {
    private readonly status_bar_item: vscode.StatusBarItem
    private readonly disposables: vscode.Disposable[] = []

    public constructor(
        private readonly cluster: ClusterManager,
        private readonly forward_manager: ForwardManager
    ) {
        this.status_bar_item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100)
        this.status_bar_item.command = "rexec.showMenu"

        this.disposables.push(
            this.status_bar_item,
            this.cluster.on_did_change(() => this.update()),
            this.forward_manager.on_did_change_tunnels(() => this.update())
        )

        this.update()
        this.status_bar_item.show()
    }

    public update(): void {
        const snapshots = this.cluster.get_snapshots()
        const tunnels = this.forward_manager.get_active_tunnels()

        this.render_text(tunnels)
        this.render_tooltip(snapshots, tunnels)
    }

    private render_text(tunnels: PortForwardInfo[]): void {
        const summary = this.cluster.get_summary()
        const tunnel_badge = tunnels.length > 0 ? ` [$(zap)${tunnels.length}]` : ""

        if (summary.total_nodes === 0) {
            this.status_bar_item.text = "$(vm) rexec: add node"
            this.status_bar_item.backgroundColor = undefined
            return
        }

        if (summary.online_nodes === 0 && summary.checking_nodes === summary.total_nodes) {
            this.status_bar_item.text = "$(sync~spin) rexec: checking..."
            this.status_bar_item.backgroundColor = undefined
            return
        }

        if (summary.online_nodes === 0) {
            this.status_bar_item.text = `$(vm-outline) rexec: offline${tunnel_badge}`
            this.status_bar_item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground")
            return
        }

        const online_label =
            summary.online_nodes === summary.total_nodes
                ? `${summary.online_nodes} online`
                : `${summary.online_nodes}/${summary.total_nodes} online`

        if (summary.total_running_tasks > 0) {
            const task_label = summary.total_running_tasks === 1 ? "1 task" : `${summary.total_running_tasks} tasks`
            this.status_bar_item.text = `$(sync~spin) rexec: ${task_label} · ${online_label}${tunnel_badge}`
        } else {
            this.status_bar_item.text = `$(vm-active) rexec: ${online_label}${tunnel_badge}`
        }
        this.status_bar_item.backgroundColor = undefined
    }

    private render_tooltip(snapshots: NodeSnapshot[], tunnels: PortForwardInfo[]): void {
        const summary = this.cluster.get_summary()
        const md = new vscode.MarkdownString("", true)
        md.isTrusted = true
        md.supportThemeIcons = true

        if (summary.total_nodes === 0) {
            md.appendMarkdown("### Rexec\n\n")
            md.appendMarkdown("No remote nodes configured.\n\n")
            md.appendMarkdown("[$(add) Add Remote Node](command:rexec.addNode)\n")
            this.status_bar_item.tooltip = md
            return
        }

        md.appendMarkdown(`### Rexec Nodes (${summary.online_nodes}/${summary.total_nodes} online)\n\n`)

        for (const snap of snapshots) {
            const icon = status_icon_markdown(snap)
            const detail = summarize_node_snapshot(snap)
            const actions =
                snap.health.status === "connected"
                    ? ` &nbsp; [$(terminal)](${command_uri("rexec.openPty", snap.node.id)} "Open Remote Shell (PTY)") [$(play)](${command_uri("rexec.runTask", snap.node.id)} "Run Detached Task") [$(plug)](${command_uri("rexec.forwardPort", snap.node.id)} "Forward Port")`
                    : ""
            md.appendMarkdown(`- ${icon} **${snap.node.name}** — ${detail}${actions}\n`)
        }

        if (tunnels.length > 0) {
            md.appendMarkdown(`\n**Port Forwards (${tunnels.length}):**\n`)
            for (const t of tunnels) {
                const conns = t.active_connections > 0 ? ` (${t.active_connections} active)` : ""
                md.appendMarkdown(`- \`127.0.0.1:${t.local_port}\` → \`${t.node_name}:${t.remote_port}\`${conns}\n`)
            }
        }

        md.appendMarkdown("\n---\n\n")
        md.appendMarkdown("[$(layout-sidebar-left) Panel](command:workbench.view.extension.rexec) &nbsp;|&nbsp; ")
        md.appendMarkdown("[$(terminal) PTY](command:rexec.openPty) &nbsp;|&nbsp; ")
        md.appendMarkdown("[$(play) Run Task](command:rexec.runTask) &nbsp;|&nbsp; ")
        md.appendMarkdown("[$(add) Add Node](command:rexec.addNode) &nbsp;|&nbsp; ")
        md.appendMarkdown("[$(refresh) Refresh](command:rexec.refresh)\n")

        this.status_bar_item.tooltip = md
    }

    public dispose(): void {
        for (const d of this.disposables) {
            d.dispose()
        }
    }
}

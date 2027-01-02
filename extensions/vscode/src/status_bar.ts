import * as vscode from "vscode"
import type { ClusterManager } from "./cluster_manager"
import type { ForwardManager } from "./forward_manager"
import type { NodeManager } from "./node_manager"
import type { RemoteNode } from "./types"

function command_uri(command: string, arg?: unknown): string {
    if (arg === undefined) {
        return `command:${command}`
    }
    return `command:${command}?${encodeURIComponent(JSON.stringify([arg]))}`
}

function build_tooltip_markdown(nodes: RemoteNode[]): string {
    const lines: string[] = []

    if (nodes.length === 0) {
        lines.push(
            "### Rexec",
            "",
            "No remote nodes configured.",
            "",
            "[$(add) Add Remote Node](command:rexec.addNode)"
        )
        return `${lines.join("\n")}\n`
    }

    lines.push("### Rexec", "")
    for (const node of nodes) {
        const actions = `[$(terminal)](${command_uri("rexec.openPty", node.id)} "Open Remote Shell (PTY)") [$(play)](${command_uri("rexec.runTask", node.id)} "Run Detached Task") [$(plug)](${command_uri("rexec.forwardPort", node.id)} "Forward Port")`
        lines.push(`- $(server) **${node.name}** &nbsp; ${actions}`)
    }

    lines.push(
        "",
        "---",
        "",
        [
            "[$(layout-sidebar-left) Panel](command:workbench.view.extension.rexec)",
            "[$(terminal) PTY](command:rexec.openPty)",
            "[$(play) Run Task](command:rexec.runTask)",
            "[$(plug) Forward](command:rexec.forwardPort)",
            "[$(add) Add Node](command:rexec.addNode)",
            "[$(refresh) Refresh](command:rexec.refresh)"
        ].join(" &nbsp;|&nbsp; ")
    )
    return `${lines.join("\n")}\n`
}

export class StatusBarController implements vscode.Disposable {
    private readonly status_bar_item: vscode.StatusBarItem
    private readonly disposables: vscode.Disposable[] = []
    private last_text: string | undefined
    private last_bg_color_id: string | undefined
    private last_tooltip_markdown: string | undefined

    public constructor(
        private readonly node_manager: NodeManager,
        private readonly cluster: ClusterManager,
        private readonly forward_manager: ForwardManager
    ) {
        this.status_bar_item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100)
        this.status_bar_item.command = "rexec.showMenu"

        this.disposables.push(
            this.status_bar_item,
            this.node_manager.on_did_change_nodes((nodes) => this.render_tooltip(nodes)),
            this.cluster.on_did_change((event) => {
                if (event.scopes.has("nodes") || event.scopes.has("health")) {
                    this.render_text()
                }
            }),
            this.forward_manager.on_did_change_tunnels(() => this.render_text())
        )

        this.render_text()
        this.render_tooltip(this.node_manager.get_nodes())
        this.status_bar_item.show()
    }

    private render_text(): void {
        const summary = this.cluster.get_summary()
        const tunnel_count = this.forward_manager.get_active_tunnels().length
        const tunnel_badge = tunnel_count > 0 ? ` [$(zap)${tunnel_count}]` : ""

        let next_text: string
        let next_bg_color_id: string | undefined

        if (summary.total_nodes === 0) {
            next_text = "$(vm) rexec: add node"
        } else if (summary.online_nodes === 0 && summary.checking_nodes === summary.total_nodes) {
            next_text = "$(sync~spin) rexec: checking..."
        } else if (summary.online_nodes === 0) {
            next_text = `$(vm-outline) rexec: offline${tunnel_badge}`
            next_bg_color_id = "statusBarItem.warningBackground"
        } else {
            const online_label =
                summary.online_nodes === summary.total_nodes
                    ? `${summary.online_nodes} online`
                    : `${summary.online_nodes}/${summary.total_nodes} online`

            if (summary.total_running_tasks > 0) {
                const task_label = summary.total_running_tasks === 1 ? "1 task" : `${summary.total_running_tasks} tasks`
                next_text = `$(sync~spin) rexec: ${task_label} · ${online_label}${tunnel_badge}`
            } else {
                next_text = `$(vm-active) rexec: ${online_label}${tunnel_badge}`
            }
        }

        if (next_text !== this.last_text) {
            this.last_text = next_text
            this.status_bar_item.text = next_text
        }
        if (next_bg_color_id !== this.last_bg_color_id) {
            this.last_bg_color_id = next_bg_color_id
            this.status_bar_item.backgroundColor = next_bg_color_id
                ? new vscode.ThemeColor(next_bg_color_id)
                : undefined
        }
    }

    private render_tooltip(nodes: RemoteNode[]): void {
        const markdown = build_tooltip_markdown(nodes)
        if (markdown === this.last_tooltip_markdown) {
            return
        }
        this.last_tooltip_markdown = markdown

        const md = new vscode.MarkdownString(markdown, true)
        md.isTrusted = true
        md.supportThemeIcons = true
        this.status_bar_item.tooltip = md
    }

    public dispose(): void {
        for (const d of this.disposables) {
            d.dispose()
        }
    }
}

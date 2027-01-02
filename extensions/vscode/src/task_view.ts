import * as vscode from "vscode"
import type { TaskInfo } from "@caller/sdk"
import type { ClusterManager } from "./cluster_manager"
import { count_running_tasks, describe_command, format_bytes, format_duration } from "./format"
import type { TaskGroupItemData, TaskItemData } from "./types"

interface MessageNode {
    kind: "message"
    id: string
    label: string
    icon: string
    description?: string
    tooltip?: string
    command?: vscode.Command
}

type TaskTreeNode = TaskGroupItemData | TaskItemData | MessageNode

function status_text(task: TaskInfo): string {
    if (task.status === "running") {
        return "running"
    }
    const elapsed = format_duration((task.ended_at ?? task.started_at) - task.started_at)
    if (task.exit_code !== null) {
        return `exit ${task.exit_code} · ${elapsed}`
    }
    if (task.signal) {
        return `${task.signal} · ${elapsed}`
    }
    return `exited · ${elapsed}`
}

function status_icon(task: TaskInfo): vscode.ThemeIcon {
    if (task.status === "running") {
        return new vscode.ThemeIcon("sync~spin")
    }
    if (task.exit_code === 0) {
        return new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
    }
    if (task.exit_code !== null) {
        return new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"))
    }
    return new vscode.ThemeIcon("debug-stop", new vscode.ThemeColor("charts.yellow"))
}

function build_task_tooltip(node_name: string, task: TaskInfo): vscode.MarkdownString {
    const md = new vscode.MarkdownString()
    md.appendCodeblock(task.cmd, "shell")
    md.appendMarkdown(`- **Node**: \`${node_name}\`\n`)
    md.appendMarkdown(`- **Task ID**: \`${task.task_id}\`\n`)
    if (task.cwd) {
        md.appendMarkdown(`- **Cwd**: \`${task.cwd}\`\n`)
    }
    md.appendMarkdown(`- **Status**: ${status_text(task)}\n`)
    md.appendMarkdown(`- **Started**: ${new Date(task.started_at).toLocaleString()}\n`)
    if (task.ended_at) {
        md.appendMarkdown(`- **Ended**: ${new Date(task.ended_at).toLocaleString()}\n`)
        md.appendMarkdown(
            `- **Log size**: ${format_bytes(task.log_bytes)}${task.log_truncated ? " (truncated)" : ""}\n`
        )
    }
    return md
}

export class TaskTreeProvider implements vscode.TreeDataProvider<TaskTreeNode>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<TaskTreeNode | undefined>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscription: vscode.Disposable
    private readonly group_nodes = new Map<string, TaskGroupItemData>()
    private last_root_key = ""

    public constructor(private readonly cluster: ClusterManager) {
        this.subscription = this.cluster.on_did_change((event) => {
            if (!event.scopes.has("nodes") && !event.scopes.has("health") && !event.scopes.has("tasks")) {
                return
            }
            const next_root_key = this.compute_root_key()
            if (event.scopes.has("nodes") || next_root_key !== this.last_root_key) {
                this.change_emitter.fire(undefined)
                return
            }
            if (event.scopes.has("tasks")) {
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
        const groups = online.filter((snap) => snap.tasks.length > 0 || snap.tasks_error !== null)
        if (groups.length > 0) {
            return groups.map((snap) => snap.node.id).join("\0")
        }
        return online.some((snap) => !snap.tasks_loaded) ? "empty:loading" : "empty:none"
    }

    public getChildren(element?: TaskTreeNode): TaskTreeNode[] {
        if (!element) {
            this.last_root_key = this.compute_root_key()
            const summary = this.cluster.get_summary()
            if (summary.total_nodes === 0) {
                this.group_nodes.clear()
                return [
                    {
                        kind: "message",
                        id: "tasks:empty:unconfigured",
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
                            id: "tasks:empty:checking",
                            label: "Checking nodes...",
                            icon: "sync~spin"
                        }
                    ]
                }
                return [
                    {
                        kind: "message",
                        id: "tasks:empty:offline",
                        label: "No online nodes",
                        description: "Start an agent to view tasks",
                        icon: "vm-outline"
                    }
                ]
            }

            const groups = online.filter((snap) => snap.tasks.length > 0 || snap.tasks_error !== null)
            if (groups.length > 0) {
                const group_ids = new Set(groups.map((snap) => snap.node.id))
                for (const existing_id of Array.from(this.group_nodes.keys())) {
                    if (!group_ids.has(existing_id)) {
                        this.group_nodes.delete(existing_id)
                    }
                }
                return groups.map((snap): TaskGroupItemData => {
                    let group = this.group_nodes.get(snap.node.id)
                    if (!group) {
                        group = { kind: "task_group", node: snap.node }
                        this.group_nodes.set(snap.node.id, group)
                    } else {
                        group.node = snap.node
                    }
                    return group
                })
            }

            this.group_nodes.clear()
            if (online.some((snap) => !snap.tasks_loaded)) {
                return [
                    {
                        kind: "message",
                        id: "tasks:empty:loading",
                        label: "Loading tasks...",
                        icon: "sync~spin"
                    }
                ]
            }

            return [
                {
                    kind: "message",
                    id: "tasks:empty:none",
                    label: "No tasks",
                    description: "Detached tasks across online nodes appear here",
                    icon: "checklist"
                }
            ]
        }

        if (element.kind !== "task_group") {
            return []
        }

        const snapshot = this.cluster.get_snapshot(element.node.id)
        if (!snapshot) {
            return []
        }

        if (snapshot.tasks_error) {
            return [
                {
                    kind: "message",
                    id: `tasks:${snapshot.node.id}:error`,
                    label: "Unable to load tasks",
                    description: snapshot.tasks_error,
                    icon: "error",
                    tooltip: snapshot.tasks_error
                }
            ]
        }

        const sorted = [...snapshot.tasks].sort((a, b) => {
            if (a.status !== b.status) {
                return a.status === "running" ? -1 : 1
            }
            return b.started_at - a.started_at
        })

        return sorted.map((task): TaskItemData => ({ kind: "task", node: snapshot.node, task }))
    }

    public getTreeItem(element: TaskTreeNode): vscode.TreeItem {
        if (element.kind === "message") {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
            item.id = element.id
            item.description = element.description
            item.tooltip = element.tooltip
            item.iconPath = new vscode.ThemeIcon(element.icon)
            item.command = element.command
            return item
        }

        if (element.kind === "task_group") {
            const snapshot = this.cluster.get_snapshot(element.node.id)
            const item = new vscode.TreeItem(element.node.name, vscode.TreeItemCollapsibleState.Expanded)
            item.id = `tasks:${element.node.id}`
            item.contextValue = "rexec.taskGroup"
            if (snapshot) {
                const running = count_running_tasks(snapshot)
                const total = snapshot.tasks.length
                if (snapshot.tasks_error) {
                    item.description = "error"
                    item.iconPath = new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"))
                } else {
                    item.description = running > 0 ? `${running} running · ${total} total` : `${total} exited`
                    item.iconPath =
                        running > 0
                            ? new vscode.ThemeIcon("sync~spin", new vscode.ThemeColor("testing.iconPassed"))
                            : new vscode.ThemeIcon("vm-active", new vscode.ThemeColor("testing.iconPassed"))
                }
            } else {
                item.iconPath = new vscode.ThemeIcon("vm-active")
            }
            return item
        }

        const task = element.task
        const item = new vscode.TreeItem(describe_command(task.cmd), vscode.TreeItemCollapsibleState.None)
        item.id = `${element.node.id}:${task.task_id}`
        item.description = status_text(task)
        item.iconPath = status_icon(task)
        item.contextValue = task.status === "running" ? "rexec.task.running" : "rexec.task.exited"
        item.command = { command: "rexec.showTaskLogs", title: "Show Task Logs", arguments: [element] }
        return item
    }

    public resolveTreeItem(item: vscode.TreeItem, element: TaskTreeNode): vscode.TreeItem {
        if (element.kind === "task") {
            const snapshot = this.cluster.get_snapshot(element.node.id)
            const latest = snapshot?.tasks.find((t) => t.task_id === element.task.task_id) ?? element.task
            item.tooltip = build_task_tooltip(element.node.name, latest)
        }
        return item
    }

    public dispose(): void {
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

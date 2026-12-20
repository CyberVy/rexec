import * as vscode from "vscode"
import type { TaskInfo } from "@caller/sdk"
import { describe_command, format_bytes, format_duration } from "./format"
import type { ServerManager } from "./server_manager"
import type { TaskManager } from "./task_manager"
import type { TaskNode } from "./types"

interface MessageNode {
    kind: "message"
    label: string
    icon: string
    description?: string
    tooltip?: string
    command?: vscode.Command
}

type TaskTreeNode = TaskNode | MessageNode

function status_text(task: TaskInfo): string {
    const elapsed = format_duration((task.ended_at ?? Date.now()) - task.started_at)
    if (task.status === "running") {
        return `running · ${elapsed}`
    }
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

function build_tooltip(task: TaskInfo): vscode.MarkdownString {
    const md = new vscode.MarkdownString()
    md.appendCodeblock(task.cmd, "shell")
    md.appendMarkdown(`- **Task ID**: \`${task.task_id}\`\n`)
    if (task.cwd) {
        md.appendMarkdown(`- **Cwd**: \`${task.cwd}\`\n`)
    }
    md.appendMarkdown(`- **Status**: ${status_text(task)}\n`)
    md.appendMarkdown(`- **Started**: ${new Date(task.started_at).toLocaleString()}\n`)
    if (task.ended_at) {
        md.appendMarkdown(`- **Ended**: ${new Date(task.ended_at).toLocaleString()}\n`)
    }
    md.appendMarkdown(`- **Log size**: ${format_bytes(task.log_bytes)}${task.log_truncated ? " (truncated)" : ""}\n`)
    return md
}

export class TaskTreeProvider implements vscode.TreeDataProvider<TaskTreeNode>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<void>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscriptions: vscode.Disposable[]

    public constructor(
        private readonly task_manager: TaskManager,
        private readonly server_manager: ServerManager
    ) {
        this.subscriptions = [
            this.task_manager.on_did_change(() => this.change_emitter.fire()),
            this.server_manager.on_did_change_active_server(() => this.change_emitter.fire())
        ]
    }

    public getChildren(): TaskTreeNode[] {
        if (!this.server_manager.get_active_server()) {
            return [
                {
                    kind: "message",
                    label: "No remote server selected",
                    description: "Add a server",
                    icon: "info",
                    command: { command: "rexec.addServer", title: "Add Remote Server" }
                }
            ]
        }

        const error = this.task_manager.get_error()
        if (error) {
            return [
                { kind: "message", label: "Unable to load tasks", description: error, icon: "error", tooltip: error }
            ]
        }
        if (!this.task_manager.is_loaded()) {
            return [{ kind: "message", label: "Loading tasks...", icon: "sync~spin" }]
        }

        const tasks = [...this.task_manager.get_tasks()].sort((a, b) => {
            if (a.status !== b.status) {
                return a.status === "running" ? -1 : 1
            }
            return b.started_at - a.started_at
        })
        if (tasks.length === 0) {
            return [
                { kind: "message", label: "No tasks", description: "Detached tasks appear here", icon: "checklist" }
            ]
        }
        return tasks.map((task): TaskNode => ({ kind: "task", task }))
    }

    public getTreeItem(node: TaskTreeNode): vscode.TreeItem {
        if (node.kind === "message") {
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None)
            item.description = node.description
            item.tooltip = node.tooltip
            item.iconPath = new vscode.ThemeIcon(node.icon)
            item.command = node.command
            return item
        }

        const task = node.task
        const item = new vscode.TreeItem(describe_command(task.cmd), vscode.TreeItemCollapsibleState.None)
        item.id = task.task_id
        item.description = status_text(task)
        item.iconPath = status_icon(task)
        item.tooltip = build_tooltip(task)
        item.contextValue = task.status === "running" ? "rexec.task.running" : "rexec.task.exited"
        item.command = { command: "rexec.showTaskLogs", title: "Show Task Logs", arguments: [node] }
        return item
    }

    public dispose(): void {
        for (const subscription of this.subscriptions) {
            subscription.dispose()
        }
        this.change_emitter.dispose()
    }
}

import * as vscode from "vscode"
import { describe_command } from "./format"
import type { MetricsManager } from "./metrics_manager"
import type { TaskLogViewer } from "./task_logs"
import type { TaskManager } from "./task_manager"
import type { TaskNode } from "./types"

export function register_task_commands(
    task_manager: TaskManager,
    log_viewer: TaskLogViewer,
    metrics_manager: MetricsManager
): vscode.Disposable[] {
    return [
        vscode.commands.registerCommand("rexec.refreshTasks", () => task_manager.refresh()),
        vscode.commands.registerCommand("rexec.refreshResources", () => metrics_manager.refresh()),
        vscode.commands.registerCommand("rexec.showTaskLogs", async (node?: TaskNode) => {
            if (node?.kind === "task") {
                await log_viewer.show(node.task)
            }
        }),
        vscode.commands.registerCommand("rexec.killTask", async (node?: TaskNode) => {
            if (node?.kind !== "task") {
                return
            }
            const choice = await vscode.window.showWarningMessage(
                `Kill task: ${describe_command(node.task.cmd)}?`,
                { modal: true },
                "Kill"
            )
            if (choice !== "Kill") {
                return
            }
            try {
                await task_manager.kill_task(node.task.task_id)
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`Failed to kill task: ${message}`)
            }
        }),
        vscode.commands.registerCommand("rexec.copyTaskCommand", async (node?: TaskNode) => {
            if (node?.kind === "task") {
                await vscode.env.clipboard.writeText(node.task.cmd)
                vscode.window.setStatusBarMessage("Rexec: command copied", 2000)
            }
        })
    ]
}

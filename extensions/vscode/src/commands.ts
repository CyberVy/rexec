import * as vscode from "vscode"
import type { CallerPool } from "./caller_pool"
import type { ClusterManager } from "./cluster_manager"
import { describe_command } from "./format"
import type { ForwardManager } from "./forward_manager"
import {
    pick_node,
    prompt_add_node,
    prompt_delete_node,
    prompt_edit_node,
    prompt_forward_port,
    prompt_manage_nodes,
    prompt_run_task,
    prompt_stop_forward,
    show_rexec_menu
} from "./menu"
import type { NodeManager } from "./node_manager"
import { open_remote_pty, prompt_attach_pty } from "./pty_terminal"
import type { TaskLogViewer } from "./task_logs"
import { open_cli_terminal } from "./terminal"
import type { ForwardItemData, NodeTargetArg, RemoteNode, TaskItemData } from "./types"

function extract_node(arg: NodeTargetArg, node_manager: NodeManager): RemoteNode | undefined {
    if (!arg) {
        return undefined
    }
    if (typeof arg === "string") {
        return node_manager.get_node(arg)
    }
    if ("kind" in arg) {
        return arg.node
    }
    return arg
}

async function resolve_target_node(
    arg: NodeTargetArg,
    node_manager: NodeManager,
    cluster: ClusterManager,
    options: { title: string; place_holder: string; online_only?: boolean; auto_select_single?: boolean }
): Promise<RemoteNode | undefined> {
    const direct = extract_node(arg, node_manager)
    if (direct) {
        return direct
    }
    return pick_node(cluster, options)
}

export function register_commands(deps: {
    node_manager: NodeManager
    cluster: ClusterManager
    callers: CallerPool
    forward_manager: ForwardManager
    log_viewer: TaskLogViewer
}): vscode.Disposable[] {
    const { node_manager, cluster, callers, forward_manager, log_viewer } = deps

    return [
        vscode.commands.registerCommand("rexec.showMenu", () =>
            show_rexec_menu(node_manager, cluster, forward_manager)
        ),
        vscode.commands.registerCommand("rexec.refresh", () => cluster.refresh_all(true)),
        vscode.commands.registerCommand("rexec.refreshNode", async (arg?: NodeTargetArg) => {
            const node = extract_node(arg, node_manager)
            if (node) {
                await cluster.refresh_node(node.id)
            } else {
                await cluster.refresh_all(true)
            }
        }),
        vscode.commands.registerCommand("rexec.refreshTasks", () => cluster.refresh_tasks()),
        vscode.commands.registerCommand("rexec.refreshResources", () => cluster.refresh_metrics()),
        vscode.commands.registerCommand("rexec.addNode", () => prompt_add_node(node_manager)),
        vscode.commands.registerCommand("rexec.manageNodes", () => prompt_manage_nodes(node_manager)),
        vscode.commands.registerCommand("rexec.editNode", async (arg?: NodeTargetArg) => {
            const node = extract_node(arg, node_manager)
            if (node) {
                await prompt_edit_node(node_manager, node)
            }
        }),
        vscode.commands.registerCommand("rexec.deleteNode", async (arg?: NodeTargetArg) => {
            const node = extract_node(arg, node_manager)
            if (node) {
                await prompt_delete_node(node_manager, node)
            }
        }),
        vscode.commands.registerCommand("rexec.copyNodeEnv", async (arg?: NodeTargetArg) => {
            const node = extract_node(arg, node_manager)
            if (!node) {
                return
            }
            const cmd = `export REXEC_HUB="${node.hub_url}" REXEC_TOKEN="${node.token}"`
            await vscode.env.clipboard.writeText(cmd)
            vscode.window.setStatusBarMessage(`Rexec: copied env export for ${node.name}`, 2500)
        }),
        vscode.commands.registerCommand("rexec.openPty", async (arg?: NodeTargetArg) => {
            const node = await resolve_target_node(arg, node_manager, cluster, {
                title: "Open Remote Shell (PTY)",
                place_holder: "Select a remote node",
                online_only: true,
                auto_select_single: true
            })
            if (node) {
                open_remote_pty(node, callers)
            }
        }),
        vscode.commands.registerCommand("rexec.attachPty", async (arg?: NodeTargetArg) => {
            const node = await resolve_target_node(arg, node_manager, cluster, {
                title: "Attach Remote PTY Session",
                place_holder: "Select a remote node",
                online_only: true,
                auto_select_single: true
            })
            if (node) {
                await prompt_attach_pty(node, callers)
            }
        }),
        vscode.commands.registerCommand("rexec.openCliTerminal", async (arg?: NodeTargetArg) => {
            const node = await resolve_target_node(arg, node_manager, cluster, {
                title: "Open Local CLI Terminal (Env)",
                place_holder: "Select a target node for CLI environment variables",
                online_only: false,
                auto_select_single: true
            })
            if (node) {
                open_cli_terminal(node)
            }
        }),
        vscode.commands.registerCommand("rexec.runTask", async (arg?: NodeTargetArg) => {
            const node = await resolve_target_node(arg, node_manager, cluster, {
                title: "Run Detached Task",
                place_holder: "Select a target node",
                online_only: true,
                auto_select_single: true
            })
            if (node) {
                await prompt_run_task(node, cluster, log_viewer)
            }
        }),
        vscode.commands.registerCommand("rexec.showTaskLogs", async (item?: TaskItemData) => {
            if (item?.kind === "task") {
                await log_viewer.show(item.node, item.task)
            }
        }),
        vscode.commands.registerCommand("rexec.killTask", async (item?: TaskItemData) => {
            if (item?.kind !== "task") {
                return
            }
            const choice = await vscode.window.showWarningMessage(
                `Kill task on ${item.node.name}: ${describe_command(item.task.cmd)}?`,
                { modal: true },
                "Kill"
            )
            if (choice !== "Kill") {
                return
            }
            try {
                await cluster.kill_task(item.node, item.task.task_id)
            } catch (err: unknown) {
                const message = err instanceof Error ? err.message : String(err)
                void vscode.window.showErrorMessage(`Failed to kill task: ${message}`)
            }
        }),
        vscode.commands.registerCommand("rexec.copyTaskCommand", async (item?: TaskItemData) => {
            if (item?.kind === "task") {
                await vscode.env.clipboard.writeText(item.task.cmd)
                vscode.window.setStatusBarMessage("Rexec: command copied", 2000)
            }
        }),
        vscode.commands.registerCommand("rexec.forwardPort", async (arg?: NodeTargetArg) => {
            const node = await resolve_target_node(arg, node_manager, cluster, {
                title: "Forward Remote Port",
                place_holder: "Select a target node",
                online_only: true,
                auto_select_single: true
            })
            if (node) {
                await prompt_forward_port(node, cluster, forward_manager)
            }
        }),
        vscode.commands.registerCommand("rexec.openForwardInBrowser", async (item?: ForwardItemData) => {
            if (item?.kind === "forward") {
                void vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${item.forward.local_port}`))
            }
        }),
        vscode.commands.registerCommand("rexec.stopForward", async (item?: ForwardItemData) => {
            if (item?.kind === "forward") {
                await forward_manager.stop_forward(item.forward.local_port)
                void vscode.window.showInformationMessage(`Stopped forward tunnel on port ${item.forward.local_port}.`)
                return
            }
            await prompt_stop_forward(forward_manager)
        })
    ]
}

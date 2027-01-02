import * as vscode from "vscode"
import { CallerPool } from "./caller_pool"
import { ClusterManager } from "./cluster_manager"
import { register_commands } from "./commands"
import { ForwardManager } from "./forward_manager"
import { ForwardsTreeProvider } from "./forwards_view"
import { MetricsTreeProvider } from "./metrics_view"
import { NodeManager } from "./node_manager"
import { NodesTreeProvider } from "./nodes_view"
import { StatusBarController } from "./status_bar"
import { TaskLogViewer } from "./task_logs"
import { TaskTreeProvider } from "./task_view"

export function activate(context: vscode.ExtensionContext): void {
    const node_manager = new NodeManager()
    const callers = new CallerPool()
    const cluster = new ClusterManager(node_manager, callers)
    const forward_manager = new ForwardManager(callers)
    const log_viewer = new TaskLogViewer(callers)
    const status_bar = new StatusBarController(node_manager, cluster, forward_manager)

    const nodes_provider = new NodesTreeProvider(cluster)
    const nodes_view = vscode.window.createTreeView("rexec.nodes", { treeDataProvider: nodes_provider })
    cluster.set_view_visible("rexec.nodes", nodes_view.visible)

    const metrics_provider = new MetricsTreeProvider(cluster)
    const resources_view = vscode.window.createTreeView("rexec.resources", { treeDataProvider: metrics_provider })
    cluster.set_view_visible("rexec.resources", resources_view.visible)

    const task_provider = new TaskTreeProvider(cluster)
    const task_view = vscode.window.createTreeView("rexec.tasks", { treeDataProvider: task_provider })
    cluster.set_view_visible("rexec.tasks", task_view.visible)

    const forwards_provider = new ForwardsTreeProvider(forward_manager)
    const forwards_view = vscode.window.createTreeView("rexec.forwards", { treeDataProvider: forwards_provider })

    const sync_forwards_context = () => {
        void vscode.commands.executeCommand(
            "setContext",
            "rexec.hasForwards",
            forward_manager.get_active_tunnels().length > 0
        )
    }
    sync_forwards_context()

    const env_watcher = vscode.workspace.createFileSystemWatcher("**/.env")
    const on_env_change = () => {
        node_manager.notify_external_change()
    }
    env_watcher.onDidChange(on_env_change)
    env_watcher.onDidCreate(on_env_change)
    env_watcher.onDidDelete(on_env_change)

    const on_config_change = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("rexec")) {
            cluster.on_configuration_changed()
        }
    })

    context.subscriptions.push(
        node_manager,
        callers,
        cluster,
        forward_manager,
        log_viewer,
        status_bar,
        nodes_provider,
        nodes_view,
        metrics_provider,
        resources_view,
        task_provider,
        task_view,
        forwards_provider,
        forwards_view,
        nodes_view.onDidChangeVisibility((e) => cluster.set_view_visible("rexec.nodes", e.visible)),
        resources_view.onDidChangeVisibility((e) => cluster.set_view_visible("rexec.resources", e.visible)),
        task_view.onDidChangeVisibility((e) => cluster.set_view_visible("rexec.tasks", e.visible)),
        forward_manager.on_did_change_tunnels(() => sync_forwards_context()),
        env_watcher,
        on_config_change,
        ...register_commands({
            node_manager,
            cluster,
            callers,
            forward_manager,
            log_viewer
        })
    )

    cluster.start()
}

export function deactivate(): void {
    // Disposables registered in context.subscriptions are automatically disposed
}

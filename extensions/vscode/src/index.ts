import * as vscode from "vscode"
import { CallerPool } from "./caller_pool"
import { register_task_commands } from "./commands"
import { is_updating_config } from "./config"
import { ForwardManager } from "./forward_manager"
import {
    prompt_add_server,
    prompt_forward_port,
    prompt_manage_servers,
    prompt_stop_forward,
    prompt_switch_server,
    show_rexec_menu
} from "./menu"
import { MetricsManager } from "./metrics_manager"
import { MetricsTreeProvider } from "./metrics_view"
import { ServerManager } from "./server_manager"
import { StateManager } from "./state_manager"
import { StatusBarController } from "./status_bar"
import { TaskLogViewer } from "./task_logs"
import { TaskManager } from "./task_manager"
import { TaskTreeProvider } from "./task_view"
import { open_rexec_terminal } from "./terminal"

export function activate(context: vscode.ExtensionContext): void {
    const server_manager = new ServerManager(context)
    const state_manager = new StateManager(server_manager)
    const forward_manager = new ForwardManager()
    const callers = new CallerPool()
    const task_manager = new TaskManager(server_manager, callers)
    const metrics_manager = new MetricsManager(server_manager, callers)
    const log_viewer = new TaskLogViewer(server_manager, callers)
    const status_bar = new StatusBarController(state_manager, forward_manager, metrics_manager)

    const task_provider = new TaskTreeProvider(task_manager, server_manager)
    const task_view = vscode.window.createTreeView("rexec.tasks", { treeDataProvider: task_provider })
    task_manager.set_visible(task_view.visible)
    const metrics_provider = new MetricsTreeProvider(metrics_manager, server_manager)
    const resources_view = vscode.window.createTreeView("rexec.resources", { treeDataProvider: metrics_provider })
    metrics_manager.set_visible(resources_view.visible)

    const env_watcher = vscode.workspace.createFileSystemWatcher("**/.env")
    const on_env_change = () => {
        void state_manager.refresh()
    }
    env_watcher.onDidChange(on_env_change)
    env_watcher.onDidCreate(on_env_change)
    env_watcher.onDidDelete(on_env_change)

    const on_config_change = vscode.workspace.onDidChangeConfiguration((e) => {
        if (is_updating_config()) {
            return
        }
        if (e.affectsConfiguration("rexec")) {
            void state_manager.refresh()
        }
    })

    context.subscriptions.push(
        server_manager,
        state_manager,
        forward_manager,
        callers,
        task_manager,
        metrics_manager,
        log_viewer,
        status_bar,
        task_provider,
        task_view,
        metrics_provider,
        resources_view,
        task_view.onDidChangeVisibility((e) => task_manager.set_visible(e.visible)),
        resources_view.onDidChangeVisibility((e) => metrics_manager.set_visible(e.visible)),
        env_watcher,
        on_config_change,
        ...register_task_commands(task_manager, log_viewer, metrics_manager),
        vscode.commands.registerCommand("rexec.refresh", () => state_manager.refresh()),
        vscode.commands.registerCommand("rexec.showMenu", () =>
            show_rexec_menu(server_manager, state_manager, forward_manager)
        ),
        vscode.commands.registerCommand("rexec.switchServer", () =>
            prompt_switch_server(server_manager, state_manager)
        ),
        vscode.commands.registerCommand("rexec.addServer", () => prompt_add_server(server_manager)),
        vscode.commands.registerCommand("rexec.manageServers", () => prompt_manage_servers(server_manager)),
        vscode.commands.registerCommand("rexec.openTerminal", () => open_rexec_terminal(server_manager)),
        vscode.commands.registerCommand("rexec.forwardPort", () =>
            prompt_forward_port(server_manager, state_manager, forward_manager)
        ),
        vscode.commands.registerCommand("rexec.stopForward", () => prompt_stop_forward(forward_manager))
    )

    state_manager.start()
}

export function deactivate(): void {
    // Disposables registered in context.subscriptions are automatically disposed
}

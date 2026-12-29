import * as vscode from "vscode"
import type { ClusterManager } from "./cluster_manager"
import { summarize_node_snapshot } from "./format"
import type { ForwardManager } from "./forward_manager"
import { validate_node_name } from "./node_config"
import { WORKSPACE_ENV_NODE_ID, type NodeManager } from "./node_manager"
import type { TaskLogViewer } from "./task_logs"
import type { NodeSnapshot, RemoteNode, TaskItemData } from "./types"

interface MenuActionItem extends vscode.QuickPickItem {
    action: () => void | Promise<void>
}

interface NodePickItem extends vscode.QuickPickItem {
    node: RemoteNode
}

function validate_name_input(val: string): string | null {
    try {
        validate_node_name(val)
        return null
    } catch (err) {
        return err instanceof Error ? err.message : String(err)
    }
}

function node_pick_icon(snapshot: NodeSnapshot): string {
    switch (snapshot.health.status) {
        case "connected":
            return "$(vm-active)"
        case "checking":
            return "$(sync~spin)"
        case "disconnected":
            return "$(vm-outline)"
        case "error":
            return "$(error)"
    }
}

export async function pick_node(
    cluster: ClusterManager,
    options?: {
        title?: string
        place_holder?: string
        online_only?: boolean
        auto_select_single?: boolean
    }
): Promise<RemoteNode | undefined> {
    const all_snapshots = cluster.get_snapshots()
    if (all_snapshots.length === 0) {
        const choice = await vscode.window.showWarningMessage(
            "No remote nodes configured. Add a node first.",
            "Add Node"
        )
        if (choice === "Add Node") {
            void vscode.commands.executeCommand("rexec.addNode")
        }
        return undefined
    }

    const candidates = options?.online_only
        ? all_snapshots.filter((snap) => snap.health.status === "connected")
        : all_snapshots

    const pool = candidates.length > 0 ? candidates : all_snapshots

    if (options?.auto_select_single && pool.length === 1) {
        return pool[0].node
    }

    const items: NodePickItem[] = pool.map((snap) => ({
        label: `${node_pick_icon(snap)} ${snap.node.name}`,
        description: summarize_node_snapshot(snap),
        detail: snap.node.hub_url,
        node: snap.node
    }))

    const selected = await vscode.window.showQuickPick(items, {
        title: options?.title || "Select Remote Node",
        placeHolder: options?.place_holder || "Choose a target node",
        matchOnDescription: true,
        matchOnDetail: true
    })

    return selected?.node
}

export async function show_rexec_menu(
    node_manager: NodeManager,
    cluster: ClusterManager,
    forward_manager: ForwardManager
): Promise<void> {
    const summary = cluster.get_summary()
    const tunnels = forward_manager.get_active_tunnels()
    const items: MenuActionItem[] = []

    const overview_desc =
        summary.total_nodes === 0
            ? "No nodes configured"
            : `${summary.online_nodes}/${summary.total_nodes} online · ${summary.total_running_tasks} running task(s)`

    items.push({
        label: "$(layout-sidebar-left) Open Rexec Panel",
        description: overview_desc,
        action: () => {
            void vscode.commands.executeCommand("workbench.view.extension.rexec")
        }
    })

    if (summary.total_nodes > 0) {
        items.push({
            label: "$(terminal) Open Remote Shell (PTY)...",
            description: "Interactive remote shell directly in VS Code",
            action: () => {
                void vscode.commands.executeCommand("rexec.openPty")
            }
        })

        items.push({
            label: "$(debug-disconnect) Attach Remote PTY Session...",
            description: "Reattach to an existing remote PTY session",
            action: () => {
                void vscode.commands.executeCommand("rexec.attachPty")
            }
        })

        items.push({
            label: "$(terminal-bash) Open Local CLI Terminal (Env)...",
            description: "Local shell with REXEC_NODE / env injected for CLI",
            action: () => {
                void vscode.commands.executeCommand("rexec.openCliTerminal")
            }
        })

        items.push({
            label: "$(play) Run Detached Task...",
            description: "Start a background command on a remote node",
            action: () => {
                void vscode.commands.executeCommand("rexec.runTask")
            }
        })

        items.push({
            label: "$(plug) Forward Remote Port...",
            description: "Create a TCP tunnel (127.0.0.1:<local> -> node:<remote>)",
            action: () => {
                void vscode.commands.executeCommand("rexec.forwardPort")
            }
        })
    }

    if (tunnels.length > 0) {
        items.push({
            label: `$(debug-stop) Stop Port Forwarding (${tunnels.length} active)...`,
            description: "Close one or all active forward tunnels",
            action: () => {
                void vscode.commands.executeCommand("rexec.stopForward")
            }
        })
    }

    items.push({
        label: "$(add) Add Remote Node...",
        description: "Save a node to ~/.config/rexec/config.json",
        action: () => {
            void vscode.commands.executeCommand("rexec.addNode")
        }
    })

    if (node_manager.get_nodes().some((n) => n.id !== WORKSPACE_ENV_NODE_ID)) {
        items.push({
            label: "$(gear) Manage Remote Nodes...",
            description: "Edit or remove configured nodes",
            action: () => {
                void vscode.commands.executeCommand("rexec.manageNodes")
            }
        })
    }

    if (summary.total_nodes > 0) {
        items.push({
            label: "$(refresh) Refresh All Nodes",
            description: "Poll health, tasks, and resources for all nodes",
            action: () => {
                void cluster.refresh_all(true)
            }
        })
    }

    const selected = await vscode.window.showQuickPick(items, {
        title: "Rexec",
        placeHolder: "Select a Rexec action",
        matchOnDescription: true
    })

    if (selected) {
        await selected.action()
    }
}

export async function prompt_run_task(
    node: RemoteNode,
    cluster: ClusterManager,
    log_viewer: TaskLogViewer
): Promise<void> {
    const cmd = await vscode.window.showInputBox({
        title: `Run Detached Task [${node.name}]`,
        prompt: "Enter the shell command to run in the background on this node",
        placeHolder: "e.g. python train.py --epochs 50",
        ignoreFocusOut: true,
        validateInput: (val) => (!val.trim() ? "Command cannot be empty" : null)
    })

    if (!cmd) {
        return
    }

    try {
        const task = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `Rexec: Starting task on ${node.name}...`,
                cancellable: false
            },
            () => cluster.run_detached_task(node, cmd.trim())
        )

        const action = await vscode.window.showInformationMessage(
            `[${node.name}] Task started: ${task.task_id.slice(0, 8)}`,
            "Show Logs"
        )
        if (action === "Show Logs") {
            const item: TaskItemData = { kind: "task", node, task }
            await log_viewer.show(item.node, item.task)
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Failed to start task on ${node.name}: ${msg}`)
    }
}

export async function prompt_add_node(node_manager: NodeManager): Promise<void> {
    const name = await vscode.window.showInputBox({
        title: "Rexec: Add Remote Node (1/3)",
        prompt: "Enter a node name (shared with rexec CLI)",
        placeHolder: "e.g. gpu-a100, dev-box, home-nas",
        ignoreFocusOut: true,
        validateInput: validate_name_input
    })

    if (!name) {
        return
    }

    const hub_url = await vscode.window.showInputBox({
        title: "Rexec: Add Remote Node (2/3)",
        prompt: "Enter Rexec Hub URL",
        placeHolder: "https://hub.example.workers.dev or http://localhost:8787",
        ignoreFocusOut: true,
        validateInput: (val) => {
            if (!val.trim()) {
                return "Hub URL cannot be empty"
            }
            return null
        }
    })

    if (!hub_url) {
        return
    }

    const token = await vscode.window.showInputBox({
        title: "Rexec: Add Remote Node (3/3)",
        prompt: "Enter Auth Token for this node",
        password: true,
        ignoreFocusOut: true,
        validateInput: (val) => {
            if (!val.trim()) {
                return "Token cannot be empty"
            }
            return null
        }
    })

    if (!token) {
        return
    }

    try {
        const created = await node_manager.add_node(name.trim(), hub_url.trim(), token.trim())
        void vscode.window.showInformationMessage(`Added remote node: ${created.name}`)
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Failed to add node: ${msg}`)
    }
}

export async function prompt_edit_node(node_manager: NodeManager, node: RemoteNode): Promise<void> {
    if (node.source !== "config") {
        void vscode.window.showInformationMessage("Workspace (.env) node is managed by your .env file.")
        return
    }

    const new_name = await vscode.window.showInputBox({
        title: `Edit Node: ${node.name} (1/3)`,
        prompt: "Node Name",
        value: node.name,
        ignoreFocusOut: true,
        validateInput: validate_name_input
    })
    if (!new_name) {
        return
    }

    const new_url = await vscode.window.showInputBox({
        title: `Edit Node: ${node.name} (2/3)`,
        prompt: "Hub URL",
        value: node.hub_url,
        ignoreFocusOut: true,
        validateInput: (val) => (!val.trim() ? "Hub URL cannot be empty" : null)
    })
    if (!new_url) {
        return
    }

    const new_token = await vscode.window.showInputBox({
        title: `Edit Node: ${node.name} (3/3)`,
        prompt: "Auth Token (leave empty to keep unchanged)",
        password: true,
        ignoreFocusOut: true
    })

    try {
        await node_manager.update_node(node.id, {
            name: new_name.trim(),
            hub_url: new_url.trim(),
            ...(new_token && new_token.trim() ? { token: new_token.trim() } : {})
        })
        void vscode.window.showInformationMessage(`Updated node "${new_name.trim()}".`)
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Failed to update node: ${msg}`)
    }
}

export async function prompt_delete_node(node_manager: NodeManager, node: RemoteNode): Promise<void> {
    if (node.source !== "config") {
        void vscode.window.showInformationMessage("Workspace (.env) node cannot be deleted from config.json.")
        return
    }

    const confirm = await vscode.window.showWarningMessage(
        `Delete remote node "${node.name}" from ~/.config/rexec/config.json?`,
        { modal: true },
        "Delete"
    )
    if (confirm === "Delete") {
        await node_manager.remove_node(node.id)
        void vscode.window.showInformationMessage(`Deleted node "${node.name}".`)
    }
}

export async function prompt_manage_nodes(node_manager: NodeManager): Promise<void> {
    const nodes = node_manager.get_nodes().filter((n) => n.id !== WORKSPACE_ENV_NODE_ID)
    if (nodes.length === 0) {
        void vscode.window.showInformationMessage("No configured nodes to manage.")
        return
    }

    interface ManageItem extends vscode.QuickPickItem {
        node: RemoteNode
    }

    const items: ManageItem[] = nodes.map((node) => ({
        label: `$(server) ${node.name}`,
        description: node.hub_url,
        node
    }))

    const selected = await vscode.window.showQuickPick(items, {
        title: "Manage Remote Nodes",
        placeHolder: "Select a node to edit or remove"
    })

    if (!selected) {
        return
    }

    const action = await vscode.window.showQuickPick(
        [
            { label: "$(edit) Edit Name, URL & Token", action: "edit" },
            { label: "$(trash) Delete Node", action: "delete" }
        ],
        {
            title: `Manage: ${selected.node.name}`,
            placeHolder: "Choose an action"
        }
    )

    if (!action) {
        return
    }

    if (action.action === "delete") {
        await prompt_delete_node(node_manager, selected.node)
    } else if (action.action === "edit") {
        await prompt_edit_node(node_manager, selected.node)
    }
}

export async function prompt_forward_port(
    node: RemoteNode,
    cluster: ClusterManager,
    forward_manager: ForwardManager
): Promise<void> {
    const snapshot = cluster.get_snapshot(node.id)
    if (snapshot && snapshot.health.status !== "connected") {
        const proceed = await vscode.window.showWarningMessage(
            `Node "${node.name}" appears to be offline. Forwarding may fail if the remote port is unreachable.`,
            "Forward Anyway",
            "Cancel"
        )
        if (proceed !== "Forward Anyway") {
            return
        }
    }

    const remote_port_str = await vscode.window.showInputBox({
        title: `Rexec Port Forward [${node.name}]`,
        prompt: "Enter remote agent port to connect to (e.g. 8080, 3000)",
        placeHolder: "8080",
        validateInput: (val) => {
            const num = parseInt(val.trim(), 10)
            if (isNaN(num) || num < 1 || num > 65535) {
                return "Port must be an integer between 1 and 65535"
            }
            return null
        }
    })

    if (!remote_port_str) {
        return
    }
    const remote_port = parseInt(remote_port_str.trim(), 10)

    const local_port_str = await vscode.window.showInputBox({
        title: `Rexec Port Forward [${node.name}]`,
        prompt: "Enter local port to listen on (127.0.0.1)",
        value: String(remote_port),
        validateInput: (val) => {
            const num = parseInt(val.trim(), 10)
            if (isNaN(num) || num < 1 || num > 65535) {
                return "Port must be an integer between 1 and 65535"
            }
            return null
        }
    })

    if (!local_port_str) {
        return
    }
    const local_port = parseInt(local_port_str.trim(), 10)

    try {
        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `Rexec: Opening tunnel 127.0.0.1:${local_port} -> ${node.name}:${remote_port}...`,
                cancellable: false
            },
            async () => {
                await forward_manager.start_forward(node, local_port, remote_port)
            }
        )

        const action = await vscode.window.showInformationMessage(
            `Forwarding 127.0.0.1:${local_port} → ${node.name}:${remote_port}`,
            "Open in Browser",
            "Stop"
        )

        if (action === "Open in Browser") {
            void vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${local_port}`))
        } else if (action === "Stop") {
            await forward_manager.stop_forward(local_port)
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Failed to forward port: ${msg}`)
    }
}

export async function prompt_stop_forward(forward_manager: ForwardManager): Promise<void> {
    const tunnels = forward_manager.get_active_tunnels()
    if (tunnels.length === 0) {
        void vscode.window.showInformationMessage("No active port forwards.")
        return
    }

    interface StopItem extends vscode.QuickPickItem {
        port?: number
        stop_all?: boolean
    }

    const items: StopItem[] = tunnels.map((t) => ({
        label: `$(plug) 127.0.0.1:${t.local_port} → ${t.node_name}:${t.remote_port}`,
        description: `${t.active_connections} active socket(s)`,
        port: t.local_port
    }))

    if (tunnels.length > 1) {
        items.unshift({
            label: "$(trash) Stop All Tunnels",
            description: `Close all ${tunnels.length} active tunnels`,
            stop_all: true
        })
    }

    const selected = await vscode.window.showQuickPick(items, {
        title: "Stop Port Forwarding",
        placeHolder: "Select tunnel to stop"
    })

    if (!selected) {
        return
    }

    if (selected.stop_all) {
        await forward_manager.stop_all()
        void vscode.window.showInformationMessage("Stopped all Rexec forward tunnels.")
    } else if (selected.port) {
        await forward_manager.stop_forward(selected.port)
        void vscode.window.showInformationMessage(`Stopped forward tunnel on port ${selected.port}.`)
    }
}

import * as vscode from "vscode"
import { validate_node_name } from "./node_config"
import type { ForwardManager } from "./forward_manager"
import { WORKSPACE_ENV_NODE_ID, type NodeManager } from "./node_manager"
import type { StateManager } from "./state_manager"

interface MenuActionItem extends vscode.QuickPickItem {
    action: () => void | Promise<void>
}

function validate_name_input(val: string): string | null {
    try {
        validate_node_name(val)
        return null
    } catch (err) {
        return err instanceof Error ? err.message : String(err)
    }
}

export async function show_rexec_menu(
    node_manager: NodeManager,
    state_manager: StateManager,
    forward_manager: ForwardManager
): Promise<void> {
    const status = state_manager.get_current_status()
    const tunnels = forward_manager.get_active_tunnels()
    const active_node = node_manager.get_active_node()
    const items: MenuActionItem[] = []

    // 1. Status overview item
    let status_label = "$(vm) Rexec: No Node Configured"
    let status_detail = "Click 'Add Remote Node' to connect"
    if (active_node) {
        if (status.status === "connected") {
            status_label = `$(vm-active) ${active_node.name}: ${status.node_id || "online"}`
            status_detail = `Online · ${status.active_tasks ?? 0} active task(s)`
        } else if (status.status === "disconnected") {
            status_label = `$(vm-outline) ${active_node.name}: Offline`
            status_detail = "Hub reachable, but no agent daemon is currently connected"
        } else if (status.status === "error") {
            status_label = `$(error) ${active_node.name}: Error`
            status_detail = status.error_message || "Failed to reach Hub"
        } else if (status.status === "checking") {
            status_label = `$(sync~spin) ${active_node.name}: Checking Health...`
            status_detail = "Querying hub endpoint..."
        }
    }

    items.push({
        label: status_label,
        detail: status_detail,
        action: () => {
            void state_manager.refresh()
        }
    })

    // 2. Node management
    items.push({
        label: "$(server-process) Switch Remote Node...",
        description: active_node ? `Current: ${active_node.name}` : "Select active node",
        action: () => {
            void vscode.commands.executeCommand("rexec.switchNode")
        }
    })

    items.push({
        label: "$(add) Add Remote Node...",
        description: "Save a node to ~/.config/rexec/config.json",
        action: () => {
            void vscode.commands.executeCommand("rexec.addNode")
        }
    })

    if (node_manager.get_nodes().some((n) => n.id !== WORKSPACE_ENV_NODE_ID)) {
        items.push({
            label: "$(gear) Manage Nodes...",
            description: "Edit or remove configured nodes",
            action: () => {
                void vscode.commands.executeCommand("rexec.manageNodes")
            }
        })
    }

    // 3. Operational actions
    items.push({
        label: "$(refresh) Refresh Status",
        description: "Poll current node connectivity and tasks",
        action: () => {
            void state_manager.refresh()
        }
    })

    items.push({
        label: "$(terminal) Open Rexec Terminal",
        description: "Terminal initialized for the active node",
        action: () => {
            void vscode.commands.executeCommand("rexec.openTerminal")
        }
    })

    items.push({
        label: "$(plug) Forward Remote Port...",
        description: "Create a TCP forward tunnel (127.0.0.1:<local> -> agent:<remote>)",
        action: () => {
            void vscode.commands.executeCommand("rexec.forwardPort")
        }
    })

    if (tunnels.length > 0) {
        items.push({
            label: `$(debug-stop) Stop Port Forwarding (${tunnels.length} active)...`,
            description: "Close one or all active forward tunnels",
            action: () => {
                void vscode.commands.executeCommand("rexec.stopForward")
            }
        })
    }

    // 4. Copy utility
    if (status.status === "connected" && status.node_id) {
        const node_id = status.node_id
        items.push({
            label: "$(copy) Copy Node ID",
            description: node_id,
            action: async () => {
                await vscode.env.clipboard.writeText(node_id)
                void vscode.window.showInformationMessage(`Copied Node ID '${node_id}' to clipboard`)
            }
        })
    }

    if (active_node) {
        items.push({
            label: "$(clippy) Copy Environment Export",
            description: `export REXEC_HUB="${active_node.hub_url}" REXEC_TOKEN="..."`,
            action: async () => {
                const cmd = `export REXEC_HUB="${active_node.hub_url}" REXEC_TOKEN="${active_node.token}"`
                await vscode.env.clipboard.writeText(cmd)
                void vscode.window.showInformationMessage("Copied REXEC env export command to clipboard")
            }
        })
    }

    const selected = await vscode.window.showQuickPick(items, {
        placeHolder: "Select a Rexec Action",
        matchOnDescription: true,
        matchOnDetail: true
    })

    if (selected) {
        await selected.action()
    }
}

export async function prompt_switch_node(node_manager: NodeManager): Promise<void> {
    const nodes = node_manager.get_nodes()
    const active = node_manager.get_active_node()

    interface NodePickItem extends vscode.QuickPickItem {
        node_id?: string
        is_add_new?: boolean
    }

    const items: NodePickItem[] = nodes.map((n) => {
        const is_current = active?.id === n.id
        const icon = is_current ? "$(check)" : "$(server)"
        return {
            label: `${icon} ${n.name}`,
            description: n.hub_url,
            detail: is_current ? "Active for current workspace" : undefined,
            node_id: n.id
        }
    })

    items.push({
        label: "$(add) Add New Remote Node...",
        description: "Configure and connect to another remote node",
        is_add_new: true
    })

    const selected = await vscode.window.showQuickPick(items, {
        title: "Switch Active Remote Node",
        placeHolder: "Select a node for this workspace"
    })

    if (!selected) {
        return
    }

    if (selected.is_add_new) {
        await prompt_add_node(node_manager)
        return
    }

    if (selected.node_id) {
        await node_manager.set_active_node(selected.node_id)
        const updated = node_manager.get_active_node()
        if (updated) {
            void vscode.window.showInformationMessage(`Switched active node to: ${updated.name}`)
        }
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
        void vscode.window.showInformationMessage(`Added and switched to node: ${created.name}`)
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        void vscode.window.showErrorMessage(`Failed to add node: ${msg}`)
    }
}

export async function prompt_manage_nodes(node_manager: NodeManager): Promise<void> {
    const nodes = node_manager.get_nodes().filter((n) => n.id !== WORKSPACE_ENV_NODE_ID)
    if (nodes.length === 0) {
        void vscode.window.showInformationMessage("No configured nodes to manage.")
        return
    }

    interface ManageItem extends vscode.QuickPickItem {
        node_id: string
        node_name: string
    }

    const items: ManageItem[] = nodes.map((n) => ({
        label: `$(server) ${n.name}`,
        description: n.hub_url,
        node_id: n.id,
        node_name: n.name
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
            { label: "$(trash) Delete Node", action: "delete" },
            { label: "$(edit) Edit Name & URL", action: "edit" }
        ],
        {
            title: `Manage: ${selected.node_name}`,
            placeHolder: "Choose an action"
        }
    )

    if (!action) {
        return
    }

    if (action.action === "delete") {
        const confirm = await vscode.window.showWarningMessage(
            `Are you sure you want to delete node "${selected.node_name}"?`,
            "Delete",
            "Cancel"
        )
        if (confirm === "Delete") {
            await node_manager.remove_node(selected.node_id)
            void vscode.window.showInformationMessage(`Deleted node "${selected.node_name}".`)
        }
    } else if (action.action === "edit") {
        const existing = nodes.find((n) => n.id === selected.node_id)
        if (!existing) return

        const new_name = await vscode.window.showInputBox({
            prompt: "Node Name",
            value: existing.name,
            validateInput: validate_name_input
        })
        if (!new_name) return

        const new_url = await vscode.window.showInputBox({
            prompt: "Hub URL",
            value: existing.hub_url,
            validateInput: (val) => (!val.trim() ? "Hub URL cannot be empty" : null)
        })
        if (!new_url) return

        const new_token = await vscode.window.showInputBox({
            prompt: "Auth Token (leave empty to keep unchanged)",
            password: true
        })

        try {
            await node_manager.update_node(selected.node_id, {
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
}

export async function prompt_forward_port(
    node_manager: NodeManager,
    state_manager: StateManager,
    forward_manager: ForwardManager
): Promise<void> {
    const node = node_manager.get_active_node()
    if (!node || !node.hub_url || !node.token) {
        void vscode.window.showWarningMessage("No remote node selected. Please configure a node first.")
        void vscode.commands.executeCommand("rexec.addNode")
        return
    }

    const status = state_manager.get_current_status()
    if (status.status !== "connected") {
        const proceed = await vscode.window.showWarningMessage(
            "Agent appears to be offline. Forwarding may fail if the remote port is unreachable.",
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
                title: `Rexec: Opening tunnel 127.0.0.1:${local_port} -> agent:${remote_port}...`,
                cancellable: false
            },
            async () => {
                await forward_manager.start_forward(node.hub_url, node.token, local_port, remote_port)
            }
        )

        const action = await vscode.window.showInformationMessage(
            `Forwarding 127.0.0.1:${local_port} -> agent:${remote_port}`,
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
        label: `$(plug) 127.0.0.1:${t.local_port} -> agent:${t.remote_port}`,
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

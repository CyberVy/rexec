import * as vscode from "vscode"
import type { NodeManager } from "./node_manager"

export function open_rexec_terminal(node_manager: NodeManager): void {
    const node = node_manager.get_active_node()
    if (!node || !node.hub_url) {
        void vscode.window
            .showWarningMessage("No remote node selected. Please add or select a node first.", "Add Node")
            .then((choice) => {
                if (choice === "Add Node") {
                    void vscode.commands.executeCommand("rexec.addNode")
                }
            })
        return
    }

    const term_name = `Rexec: ${node.name}`
    const existing_terminal = vscode.window.terminals.find((t) => t.name === term_name || t.name === "Rexec")
    if (existing_terminal) {
        existing_terminal.show()
        return
    }

    const env: Record<string, string> =
        node.source === "config"
            ? { REXEC_NODE: node.name }
            : {
                  REXEC_HUB: node.hub_url,
                  REXEC_TOKEN: node.token
              }

    const terminal = vscode.window.createTerminal({
        name: term_name,
        env
    })

    terminal.show()
}

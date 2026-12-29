import * as vscode from "vscode"
import type { RemoteNode } from "./types"

export function open_cli_terminal(node: RemoteNode): void {
    const term_name = `Rexec CLI: ${node.name}`
    const existing_terminal = vscode.window.terminals.find((t) => t.name === term_name)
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

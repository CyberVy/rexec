import * as vscode from "vscode"
import type { ForwardManager } from "./forward_manager"
import type { ForwardItemData } from "./types"

export class ForwardsTreeProvider implements vscode.TreeDataProvider<ForwardItemData>, vscode.Disposable {
    private readonly change_emitter = new vscode.EventEmitter<void>()
    public readonly onDidChangeTreeData = this.change_emitter.event
    private readonly subscription: vscode.Disposable

    public constructor(private readonly forward_manager: ForwardManager) {
        this.subscription = this.forward_manager.on_did_change_tunnels(() => this.change_emitter.fire())
    }

    public getChildren(): ForwardItemData[] {
        return this.forward_manager.get_active_tunnels().map((forward) => ({
            kind: "forward",
            forward
        }))
    }

    public getTreeItem(element: ForwardItemData): vscode.TreeItem {
        const f = element.forward
        const item = new vscode.TreeItem(
            `127.0.0.1:${f.local_port} → ${f.node_name}:${f.remote_port}`,
            vscode.TreeItemCollapsibleState.None
        )
        item.id = `forward:${f.local_port}`
        item.description = f.active_connections > 0 ? `${f.active_connections} active` : "idle"
        item.iconPath = new vscode.ThemeIcon("plug", new vscode.ThemeColor("testing.iconPassed"))
        item.tooltip = `Local 127.0.0.1:${f.local_port} → ${f.node_name}:${f.remote_port} (started ${f.created_at.toLocaleTimeString()})`
        item.contextValue = "rexec.forward"
        return item
    }

    public dispose(): void {
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

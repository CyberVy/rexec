import * as vscode from "vscode"
import { RexecCaller } from "@caller/sdk"
import type { RemoteNode } from "./types"

export class CallerPool implements vscode.Disposable {
    private readonly callers = new Map<string, RexecCaller>()

    public get(node: Pick<RemoteNode, "hub_url" | "token">): RexecCaller {
        const key = `${node.hub_url.trim()}|${node.token.trim()}`
        let caller = this.callers.get(key)
        if (!caller) {
            caller = new RexecCaller({ hub_url: node.hub_url, token: node.token })
            this.callers.set(key, caller)
        }
        return caller
    }

    public dispose(): void {
        for (const caller of this.callers.values()) {
            caller.close()
        }
        this.callers.clear()
    }
}

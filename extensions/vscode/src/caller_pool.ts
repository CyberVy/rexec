import * as vscode from "vscode"
import { RexecCaller } from "@caller/sdk"
import type { RemoteServer } from "./types"

export class CallerPool implements vscode.Disposable {
    private readonly callers = new Map<string, RexecCaller>()

    public get(server: Pick<RemoteServer, "hub_url" | "token">): RexecCaller {
        const key = `${server.hub_url.trim()}|${server.token.trim()}`
        let caller = this.callers.get(key)
        if (!caller) {
            caller = new RexecCaller({ hub_url: server.hub_url, token: server.token })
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

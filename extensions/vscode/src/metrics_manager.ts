import * as vscode from "vscode"
import type { NodeMetrics } from "@caller/sdk"
import type { CallerPool } from "./caller_pool"
import type { ServerManager } from "./server_manager"
import { ViewPoller } from "./view_poller"

const POLL_INTERVAL_MS = 5000
const REQUEST_TIMEOUT_MS = 8000

export class MetricsManager implements vscode.Disposable {
    private metrics: NodeMetrics | null = null
    private updated_at = 0
    private error_message: string | null = null
    private request: AbortController | null = null
    private readonly change_emitter = new vscode.EventEmitter<void>()
    public readonly on_did_change = this.change_emitter.event
    private readonly poller: ViewPoller
    private readonly subscription: vscode.Disposable

    public constructor(
        private readonly server_manager: ServerManager,
        private readonly callers: CallerPool
    ) {
        this.poller = new ViewPoller(POLL_INTERVAL_MS, () => void this.refresh())
        this.subscription = this.server_manager.on_did_change_active_server(() => {
            this.reset()
            if (this.poller.is_running()) {
                void this.refresh()
            }
        })
    }

    public set_visible(visible: boolean): void {
        this.poller.set_visible(visible)
    }

    public get_metrics(): NodeMetrics | null {
        return this.metrics
    }

    public get_error(): string | null {
        return this.error_message
    }

    /** Returns the last metrics only if they are recent enough to be trusted. */
    public get_fresh(max_age_ms: number): NodeMetrics | null {
        if (!this.metrics || Date.now() - this.updated_at > max_age_ms) {
            return null
        }
        return this.metrics
    }

    public async refresh(): Promise<void> {
        this.request?.abort()
        const server = this.server_manager.get_active_server()
        if (!server || !server.hub_url || !server.token) {
            this.request = null
            if (this.metrics || this.error_message !== null) {
                this.reset()
            }
            return
        }

        const controller = new AbortController()
        this.request = controller
        let timed_out = false
        const timer = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, REQUEST_TIMEOUT_MS)

        try {
            const metrics = await this.callers.get(server).get_metrics(controller.signal)
            if (this.request !== controller) {
                return
            }
            this.metrics = metrics
            this.updated_at = Date.now()
            this.error_message = null
        } catch (err: unknown) {
            if (this.request !== controller || (controller.signal.aborted && !timed_out)) {
                return
            }
            this.metrics = null
            if (timed_out) {
                this.error_message = "Request timed out"
            } else {
                this.error_message = err instanceof Error ? err.message : String(err)
            }
        } finally {
            clearTimeout(timer)
        }
        this.change_emitter.fire()
    }

    private reset(): void {
        this.request?.abort()
        this.request = null
        this.metrics = null
        this.updated_at = 0
        this.error_message = null
        this.change_emitter.fire()
    }

    public dispose(): void {
        this.request?.abort()
        this.poller.dispose()
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

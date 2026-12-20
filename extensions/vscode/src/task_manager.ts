import * as vscode from "vscode"
import type { TaskInfo } from "@caller/sdk"
import type { CallerPool } from "./caller_pool"
import { describe_command } from "./format"
import type { ServerManager } from "./server_manager"
import type { RemoteServer, TaskNode } from "./types"
import { ViewPoller } from "./view_poller"

const POLL_INTERVAL_MS = 5000
const REQUEST_TIMEOUT_MS = 8000

export class TaskManager implements vscode.Disposable {
    private tasks: TaskInfo[] = []
    private error_message: string | null = null
    private loaded = false
    private request: AbortController | null = null
    private readonly watchers = new Map<string, AbortController>()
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

    public get_tasks(): TaskInfo[] {
        return this.tasks
    }

    public get_error(): string | null {
        return this.error_message
    }

    public is_loaded(): boolean {
        return this.loaded
    }

    public async refresh(): Promise<void> {
        this.request?.abort()
        const server = this.server_manager.get_active_server()
        if (!server || !server.hub_url || !server.token) {
            this.request = null
            if (this.loaded || this.error_message !== null) {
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
            const tasks = await this.callers.get(server).list_tasks(controller.signal)
            if (this.request !== controller) {
                return
            }
            this.tasks = tasks
            this.error_message = null
            this.loaded = true
            this.watch_running(server, tasks)
        } catch (err: unknown) {
            if (this.request !== controller || (controller.signal.aborted && !timed_out)) {
                return
            }
            if (timed_out) {
                this.error_message = "Request timed out"
            } else {
                this.error_message = err instanceof Error ? err.message : String(err)
            }
            this.loaded = true
        } finally {
            clearTimeout(timer)
        }
        this.change_emitter.fire()
    }

    public async kill_task(task_id: string): Promise<void> {
        const server = this.server_manager.get_active_server()
        if (!server) {
            throw new Error("No remote server selected")
        }
        await this.callers.get(server).kill_task(task_id)
        await this.refresh()
    }

    private watch_running(server: RemoteServer, tasks: TaskInfo[]): void {
        const caller = this.callers.get(server)
        for (const task of tasks) {
            if (task.status !== "running" || this.watchers.has(task.task_id)) {
                continue
            }
            const controller = new AbortController()
            this.watchers.set(task.task_id, controller)
            void caller.wait_task(task.task_id, { signal: controller.signal }).then(
                (event) => {
                    if (this.watchers.get(task.task_id) !== controller) {
                        return
                    }
                    this.watchers.delete(task.task_id)
                    this.notify_exit(task, event.code, event.signal ?? null)
                    void this.refresh()
                },
                () => {
                    if (this.watchers.get(task.task_id) === controller) {
                        this.watchers.delete(task.task_id)
                    }
                }
            )
        }
    }

    private notify_exit(task: TaskInfo, code: number | null, signal: string | null): void {
        const label = describe_command(task.cmd)
        const node: TaskNode = {
            kind: "task",
            task: { ...task, status: "exited", exit_code: code, signal, ended_at: Date.now() }
        }

        let pick: Thenable<string | undefined>
        if (code === 0) {
            pick = vscode.window.showInformationMessage(`Rexec task finished: ${label}`, "Show Logs")
        } else if (code !== null) {
            pick = vscode.window.showWarningMessage(`Rexec task failed (exit code ${code}): ${label}`, "Show Logs")
        } else {
            const by_signal = signal ? ` by ${signal}` : ""
            pick = vscode.window.showWarningMessage(`Rexec task terminated${by_signal}: ${label}`, "Show Logs")
        }
        void pick.then((choice) => {
            if (choice === "Show Logs") {
                void vscode.commands.executeCommand("rexec.showTaskLogs", node)
            }
        })
    }

    private abort_watchers(): void {
        for (const controller of this.watchers.values()) {
            controller.abort()
        }
        this.watchers.clear()
    }

    private reset(): void {
        this.request?.abort()
        this.request = null
        this.abort_watchers()
        this.tasks = []
        this.error_message = null
        this.loaded = false
        this.change_emitter.fire()
    }

    public dispose(): void {
        this.request?.abort()
        this.abort_watchers()
        this.poller.dispose()
        this.subscription.dispose()
        this.change_emitter.dispose()
    }
}

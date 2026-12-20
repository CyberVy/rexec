import * as vscode from "vscode"
import type { TaskInfo } from "@caller/sdk"
import type { CallerPool } from "./caller_pool"
import type { ServerManager } from "./server_manager"

interface LogSession {
    channel: vscode.OutputChannel
    controller: AbortController | null
}

export class TaskLogViewer implements vscode.Disposable {
    private readonly sessions = new Map<string, LogSession>()
    private readonly subscription: vscode.Disposable

    public constructor(
        private readonly server_manager: ServerManager,
        private readonly callers: CallerPool
    ) {
        this.subscription = this.server_manager.on_did_change_active_server(() => this.stop_streams())
    }

    public async show(task: TaskInfo): Promise<void> {
        const server = this.server_manager.get_active_server()
        if (!server) {
            void vscode.window.showWarningMessage("No remote server selected.")
            return
        }

        const key = `${server.id}:${task.task_id}`
        let session = this.sessions.get(key)
        if (!session) {
            const channel = vscode.window.createOutputChannel(`Rexec Task ${task.task_id.slice(0, 8)}`)
            session = { channel, controller: null }
            this.sessions.set(key, session)
        }
        session.channel.show(true)
        if (session.controller) {
            return
        }

        const channel = session.channel
        const controller = new AbortController()
        session.controller = controller
        channel.clear()
        channel.appendLine(`$ ${task.cmd}`)
        if (task.cwd) {
            channel.appendLine(`# cwd: ${task.cwd}`)
        }

        try {
            const done = await this.callers
                .get(server)
                .stream_task_logs(
                    task.task_id,
                    { follow: task.status === "running", signal: controller.signal },
                    (_stream, data) => channel.append(data)
                )
            let outcome = `[task ${done.status}`
            if (done.exit_code !== null) {
                outcome += `, exit code ${done.exit_code}`
            }
            if (done.signal) {
                outcome += `, signal ${done.signal}`
            }
            if (done.truncated) {
                outcome += ", older output truncated"
            }
            channel.appendLine("")
            channel.appendLine(`${outcome}]`)
        } catch (err: unknown) {
            if (!controller.signal.aborted) {
                const message = err instanceof Error ? err.message : String(err)
                channel.appendLine("")
                channel.appendLine(`[log stream error: ${message}]`)
            }
        } finally {
            if (session.controller === controller) {
                session.controller = null
            }
        }
    }

    private stop_streams(): void {
        for (const session of this.sessions.values()) {
            session.controller?.abort()
            session.controller = null
        }
    }

    public dispose(): void {
        this.stop_streams()
        for (const session of this.sessions.values()) {
            session.channel.dispose()
        }
        this.sessions.clear()
        this.subscription.dispose()
    }
}

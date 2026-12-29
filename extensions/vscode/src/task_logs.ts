import * as vscode from "vscode"
import type { TaskInfo } from "@caller/sdk"
import type { CallerPool } from "./caller_pool"
import type { RemoteNode } from "./types"

interface LogSession {
    channel: vscode.OutputChannel
    controller: AbortController | null
}

export class TaskLogViewer implements vscode.Disposable {
    private readonly sessions = new Map<string, LogSession>()

    public constructor(private readonly callers: CallerPool) {}

    public async show(node: RemoteNode, task: TaskInfo): Promise<void> {
        const key = `${node.id}:${task.task_id}`
        let session = this.sessions.get(key)
        if (!session) {
            const channel = vscode.window.createOutputChannel(`Rexec [${node.name}] ${task.task_id.slice(0, 8)}`)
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
        channel.appendLine(`# node: ${node.name}`)
        channel.appendLine(`$ ${task.cmd}`)
        if (task.cwd) {
            channel.appendLine(`# cwd: ${task.cwd}`)
        }

        try {
            const done = await this.callers
                .get(node)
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

    public dispose(): void {
        for (const session of this.sessions.values()) {
            session.controller?.abort()
            session.controller = null
            session.channel.dispose()
        }
        this.sessions.clear()
    }
}

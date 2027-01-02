import { BaseController } from "@/infra/base_controller"
import { consola } from "consola"
import type { TaskInfo } from "@caller/sdk"
import { get_online_agents, session_controller } from "./session_controller"

const logger = consola.withTag("ExecController")

export interface ExecChunk {
    stream: "stdout" | "stderr"
    data: string
    timestamp: number
}

export interface TaskLogViewerState {
    agent_id: string
    agent_name: string
    task: TaskInfo
    chunks: ExecChunk[]
    is_streaming: boolean
    truncated: boolean
    error: string | null
    updated_at: number
}

export interface ExecState {
    is_tasks_sheet_open: boolean
    target_node_id: string | null
    is_running: boolean
    is_starting_detached: boolean
    command: string
    cwd: string
    exit_code: number | null
    duration_ms: number | null
    error: string | null
    chunks: ExecChunk[]
    log_viewer: TaskLogViewerState | null
}

function pick_default_target_node_id(): string | null {
    const online = get_online_agents(session_controller.state)
    if (online.length > 0) return online[0].id
    return session_controller.state.agent_ids[0] ?? null
}

export class ExecController extends BaseController<ExecState> {
    private abort_controller: AbortController | null = null
    private log_abort_controller: AbortController | null = null
    private has_explicit_node = false

    constructor() {
        super()
        this._state = {
            is_tasks_sheet_open: false,
            target_node_id: pick_default_target_node_id(),
            is_running: false,
            is_starting_detached: false,
            command: "uname -a",
            cwd: "",
            exit_code: null,
            duration_ms: null,
            error: null,
            chunks: [],
            log_viewer: null
        }

        session_controller.addEventListener("change", () => {
            const current_id = this.state.target_node_id
            const current_agent = current_id ? session_controller.state.agents[current_id] : undefined

            let next_target_id = current_id
            if (current_id && !current_agent) {
                this.has_explicit_node = false
                next_target_id = pick_default_target_node_id()
            } else if (!current_id) {
                next_target_id = pick_default_target_node_id()
            } else if (!this.has_explicit_node && current_agent?.status !== "online") {
                const online = get_online_agents(session_controller.state)
                if (online.length > 0) {
                    next_target_id = online[0].id
                }
            }

            let next_log_viewer = this.state.log_viewer
            if (next_log_viewer) {
                const log_agent = session_controller.state.agents[next_log_viewer.agent_id]
                if (!log_agent) {
                    this.log_abort_controller?.abort()
                    this.log_abort_controller = null
                    next_log_viewer = null
                } else {
                    const updated_task = log_agent.tasks.find((t) => t.task_id === next_log_viewer!.task.task_id)
                    if (
                        updated_task &&
                        (updated_task.status !== next_log_viewer.task.status ||
                            updated_task.exit_code !== next_log_viewer.task.exit_code ||
                            updated_task.signal !== next_log_viewer.task.signal ||
                            updated_task.log_bytes !== next_log_viewer.task.log_bytes ||
                            updated_task.ended_at !== next_log_viewer.task.ended_at ||
                            log_agent.name !== next_log_viewer.agent_name)
                    ) {
                        next_log_viewer = {
                            ...next_log_viewer,
                            agent_name: log_agent.name,
                            task: updated_task,
                            updated_at: Date.now()
                        }
                    }
                }
            }

            if (next_target_id !== current_id || next_log_viewer !== this.state.log_viewer) {
                this.update_state({
                    target_node_id: next_target_id,
                    log_viewer: next_log_viewer
                })
            }
        })
    }

    public open_tasks_sheet(): void {
        if (!this.state.is_tasks_sheet_open) {
            this.update_state({ is_tasks_sheet_open: true })
        }
        void session_controller.refresh_all_tasks()
    }

    public close_tasks_sheet(): void {
        if (!this.state.is_tasks_sheet_open) return
        this.update_state({ is_tasks_sheet_open: false })
    }

    public select_node(node_id: string): void {
        if (!session_controller.state.agents[node_id]) return
        this.has_explicit_node = true
        if (this.state.target_node_id === node_id) return
        this.update_state({ target_node_id: node_id })
    }

    public set_command(command: string): void {
        this.update_state({ command })
    }

    public set_cwd(cwd: string): void {
        this.update_state({ cwd })
    }

    public clear_output(): void {
        this.update_state({
            chunks: [],
            exit_code: null,
            duration_ms: null,
            error: null
        })
    }

    public abort(): void {
        if (this.abort_controller) {
            this.abort_controller.abort()
            this.abort_controller = null
            this.update_state({
                is_running: false,
                error: "Execution aborted by user"
            })
        }
    }

    public async run(
        command_to_run?: string,
        cwd_override?: string,
        node_id_override?: string
    ): Promise<number | null> {
        const cmd = (command_to_run ?? this.state.command).trim()
        if (!cmd) return null

        if (this.state.is_running) {
            this.abort()
        }

        const target_id = node_id_override ?? this.state.target_node_id ?? pick_default_target_node_id()
        const caller = target_id ? session_controller.get_caller(target_id) : null
        if (!target_id || !caller) {
            this.update_state({
                is_running: false,
                error: "Select an online node first"
            })
            return null
        }

        const cwd = cwd_override ?? (this.state.cwd.trim() || undefined)

        this.abort_controller = new AbortController()
        const signal = this.abort_controller.signal

        this.update_state({
            target_node_id: target_id,
            is_running: true,
            command: cmd,
            cwd: cwd || "",
            exit_code: null,
            duration_ms: null,
            error: null,
            chunks: []
        })

        const start_time = performance.now()

        try {
            const exit_code = await caller.exec(
                {
                    cmd,
                    cwd,
                    signal
                },
                (stream, data) => {
                    const chunk: ExecChunk = {
                        stream,
                        data,
                        timestamp: Date.now()
                    }
                    const current_chunks = this.state.chunks ?? []
                    this.update_state({
                        chunks: [...current_chunks, chunk]
                    })
                }
            )

            const duration = Math.round(performance.now() - start_time)
            this.update_state({
                is_running: false,
                exit_code,
                duration_ms: duration
            })
            return exit_code
        } catch (err) {
            if (signal.aborted) {
                return null
            }
            const message = err instanceof Error ? err.message : String(err)
            logger.error("Exec command failed", message)
            const duration = Math.round(performance.now() - start_time)
            this.update_state({
                is_running: false,
                error: message,
                duration_ms: duration
            })
            return null
        } finally {
            this.abort_controller = null
        }
    }

    public async run_detached(
        command_to_run?: string,
        cwd_override?: string,
        node_id_override?: string
    ): Promise<TaskInfo | null> {
        const cmd = (command_to_run ?? this.state.command).trim()
        if (!cmd) return null

        const target_id = node_id_override ?? this.state.target_node_id ?? pick_default_target_node_id()
        if (!target_id || !session_controller.state.agents[target_id]) {
            this.update_state({
                error: "Select an online node first"
            })
            return null
        }

        const cwd = cwd_override ?? (this.state.cwd.trim() || undefined)
        this.update_state({
            target_node_id: target_id,
            is_starting_detached: true,
            command: cmd,
            cwd: cwd || "",
            error: null
        })

        try {
            const task = await session_controller.start_detached_task(target_id, cmd, cwd)
            this.update_state({
                is_starting_detached: false
            })
            void this.open_task_logs(target_id, task)
            return task
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            logger.error("Failed to start detached task", message)
            this.update_state({
                is_starting_detached: false,
                error: message
            })
            return null
        }
    }

    public async open_task_logs(agent_id: string, task: TaskInfo): Promise<void> {
        this.log_abort_controller?.abort()
        const controller = new AbortController()
        this.log_abort_controller = controller

        const agent = session_controller.state.agents[agent_id]
        const agent_name = agent?.name ?? agent_id
        const latest_task = agent?.tasks.find((t) => t.task_id === task.task_id) ?? task

        this.update_state({
            log_viewer: {
                agent_id,
                agent_name,
                task: latest_task,
                chunks: [],
                is_streaming: true,
                truncated: Boolean(latest_task.log_truncated),
                error: null,
                updated_at: Date.now()
            }
        })

        const caller = session_controller.get_caller(agent_id)
        if (!caller) {
            this.update_state({
                log_viewer: {
                    agent_id,
                    agent_name,
                    task: latest_task,
                    chunks: [],
                    is_streaming: false,
                    truncated: Boolean(latest_task.log_truncated),
                    error: "Target node is unavailable",
                    updated_at: Date.now()
                }
            })
            return
        }

        try {
            const done = await caller.stream_task_logs(
                latest_task.task_id,
                { follow: latest_task.status === "running", signal: controller.signal },
                (stream, data) => {
                    if (this.log_abort_controller !== controller) return
                    const current = this.state.log_viewer
                    if (!current || current.task.task_id !== latest_task.task_id || current.agent_id !== agent_id) {
                        return
                    }
                    const now = Date.now()
                    const next_chunk: ExecChunk = {
                        stream: stream === "stderr" ? "stderr" : "stdout",
                        data,
                        timestamp: now
                    }
                    this.update_state({
                        log_viewer: {
                            ...current,
                            chunks: [...current.chunks, next_chunk],
                            updated_at: now
                        }
                    })
                }
            )

            if (this.log_abort_controller !== controller) return
            const current = this.state.log_viewer
            if (!current) return

            this.update_state({
                log_viewer: {
                    ...current,
                    is_streaming: false,
                    truncated: Boolean(done.truncated),
                    updated_at: Date.now(),
                    task: {
                        ...current.task,
                        status: done.status,
                        exit_code: done.exit_code,
                        signal: done.signal
                    }
                }
            })
            void session_controller.refresh_agent_tasks(agent_id)
        } catch (err) {
            if (controller.signal.aborted || this.log_abort_controller !== controller) return
            const current = this.state.log_viewer
            if (!current) return
            const message = err instanceof Error ? err.message : String(err)
            this.update_state({
                log_viewer: {
                    ...current,
                    is_streaming: false,
                    error: message
                }
            })
        } finally {
            if (this.log_abort_controller === controller) {
                this.log_abort_controller = null
            }
        }
    }

    public async reload_task_logs(): Promise<void> {
        const current = this.state.log_viewer
        if (!current) return
        const agent = session_controller.state.agents[current.agent_id]
        const fresh_task = agent?.tasks.find((t) => t.task_id === current.task.task_id) ?? current.task
        await this.open_task_logs(current.agent_id, fresh_task)
    }

    public close_task_logs(): void {
        if (this.log_abort_controller) {
            this.log_abort_controller.abort()
            this.log_abort_controller = null
        }
        if (this.state.log_viewer !== null) {
            this.update_state({ log_viewer: null })
        }
    }
}

export const exec_controller = new ExecController()

if (typeof window !== "undefined") {
    window.addEventListener("pagehide", () => {
        exec_controller.abort()
        exec_controller.close_task_logs()
    })
}

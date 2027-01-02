import { BaseController } from "@/infra/base_controller"
import { LocalStorageMap } from "@/infra/storage/kv"
import { consola } from "consola"
import { RexecCaller, type HubChannelHealth, type HubStatus, type NodeMetrics, type TaskInfo } from "@caller/sdk"
import { parse_nodes_config, serialize_nodes_config } from "@/core/node_config"

const logger = consola.withTag("SessionController")

const HEALTH_TIMEOUT_MS = 6000
const HEALTH_POLL_INTERVAL_MS = 15_000
const HEALTH_RETRY_DELAY_MS = 1000
const HEALTH_RECOVERY_INTERVAL_MS = 5000
const HEALTH_FAILURE_THRESHOLD = 2
const DETAIL_POLL_INTERVAL_MS = 5000
const DETAIL_TIMEOUT_MS = 8000

export type AgentStatus = "checking" | "online" | "partial" | "offline" | "error"

const AGENT_STATUS_SORT_RANK: Record<AgentStatus, number> = {
    online: 0,
    checking: 1,
    partial: 2,
    offline: 3,
    error: 4
}

export interface TaskNotification {
    id: string
    agent_id: string
    agent_name: string
    task: TaskInfo
    exit_code: number | null
    signal: string | null
    timestamp: number
}

export interface AgentRecord {
    id: string
    name: string
    hub_url: string
    token: string
    node_id?: string
    status: AgentStatus
    is_refreshing: boolean
    channels?: HubChannelHealth
    latency_ms: number | null
    last_checked_at: number | null
    error: string | null
    active_tasks: number
    metrics: NodeMetrics | null
    metrics_updated_at: number | null
    metrics_error: string | null
    tasks: TaskInfo[]
    tasks_loaded: boolean
    tasks_error: string | null
}

export type StoredAgentEntity = Pick<AgentRecord, "id" | "name" | "hub_url" | "token" | "node_id">

export interface SessionState {
    agent_ids: string[]
    agents: Record<string, AgentRecord>
    is_refreshing: boolean
    notification: TaskNotification | null
}

interface AgentProbeRuntime {
    controller: AbortController | null
    timer: ReturnType<typeof setTimeout> | null
    consecutive_failures: number
}

const order_store = new LocalStorageMap<string[]>("rexec_orders")
const agent_store = new LocalStorageMap<StoredAgentEntity>("rexec_agents")

function create_runtime_record(stored: StoredAgentEntity): AgentRecord {
    const has_hub_url = stored.hub_url.trim().length > 0
    return {
        ...stored,
        status: has_hub_url ? "checking" : "error",
        is_refreshing: false,
        latency_ms: null,
        last_checked_at: null,
        error: has_hub_url ? null : "Hub URL is empty",
        active_tasks: 0,
        metrics: null,
        metrics_updated_at: null,
        metrics_error: null,
        tasks: [],
        tasks_loaded: false,
        tasks_error: null
    }
}

function derive_hub_status(hub_status: HubStatus): "online" | "partial" | "offline" {
    if (hub_status.agent_connected) return "online"
    const channels = hub_status.channels
    if (channels && (channels.pty || channels.exec || channels.file || channels.forward)) {
        return "partial"
    }
    return "offline"
}

function is_transient_health_error(err: unknown, timed_out: boolean, message: string): boolean {
    if (timed_out) return true
    if (err instanceof SyntaxError) return false
    if (/^HTTP 4(?!08|29)\d\d\b/.test(message)) return false
    return true
}

export function count_agent_running_tasks(agent: AgentRecord): number {
    if (agent.status !== "online") return 0
    if (agent.tasks_loaded) {
        return agent.tasks.filter((task) => task.status === "running").length
    }
    return agent.active_tasks
}

export function get_sorted_agents(state: Readonly<SessionState>): AgentRecord[] {
    const list: AgentRecord[] = []
    for (const id of state.agent_ids) {
        const agent = state.agents[id]
        if (agent) list.push(agent)
    }
    const order_index = new Map(state.agent_ids.map((id, idx) => [id, idx]))
    return list.sort((a, b) => {
        const rank_diff = AGENT_STATUS_SORT_RANK[a.status] - AGENT_STATUS_SORT_RANK[b.status]
        if (rank_diff !== 0) return rank_diff
        return (order_index.get(a.id) ?? 0) - (order_index.get(b.id) ?? 0)
    })
}

export function get_online_agents(state: Readonly<SessionState>): AgentRecord[] {
    return get_sorted_agents(state).filter((agent) => agent.status === "online")
}

export function get_total_running_tasks(state: Readonly<SessionState>): number {
    let total = 0
    for (const id of state.agent_ids) {
        const agent = state.agents[id]
        if (agent) total += count_agent_running_tasks(agent)
    }
    return total
}

export class SessionController extends BaseController<SessionState> {
    private is_monitoring = false
    private health_interval_ms = HEALTH_POLL_INTERVAL_MS
    private detail_interval_ms = DETAIL_POLL_INTERVAL_MS
    private detail_timer: ReturnType<typeof setInterval> | null = null
    private readonly callers = new Map<string, { hub_url: string; token: string; caller: RexecCaller }>()
    private readonly probes = new Map<string, AgentProbeRuntime>()
    private readonly metrics_requests = new Map<string, AbortController>()
    private readonly tasks_requests = new Map<string, AbortController>()
    private readonly task_watchers = new Map<string, AbortController>()

    constructor() {
        super()

        const agent_ids = order_store.get("agents") ?? []
        const agents: Record<string, AgentRecord> = {}

        for (const id of agent_ids) {
            const stored = agent_store.get(id)
            if (stored) {
                agents[id] = create_runtime_record(stored)
            }
        }

        const valid_ids = agent_ids.filter((id) => !!agents[id])
        if (valid_ids.length !== agent_ids.length) {
            order_store.set("agents", valid_ids)
        }

        this._state = {
            agent_ids: valid_ids,
            agents,
            is_refreshing: false,
            notification: null
        }
    }

    private is_page_visible(): boolean {
        return typeof document === "undefined" || document.visibilityState !== "hidden"
    }

    private get_probe_runtime(agent_id: string): AgentProbeRuntime {
        let runtime = this.probes.get(agent_id)
        if (!runtime) {
            runtime = { controller: null, timer: null, consecutive_failures: 0 }
            this.probes.set(agent_id, runtime)
        }
        return runtime
    }

    private clear_probe_timer(agent_id: string): void {
        const runtime = this.probes.get(agent_id)
        if (!runtime?.timer) return
        clearTimeout(runtime.timer)
        runtime.timer = null
    }

    private schedule_next_probe(agent_id: string, delay_ms: number): void {
        this.clear_probe_timer(agent_id)
        if (!this.is_monitoring || !this.is_page_visible()) return
        if (!this.state.agents[agent_id]) return

        const runtime = this.get_probe_runtime(agent_id)
        runtime.timer = setTimeout(() => {
            runtime.timer = null
            void this.refresh_agent_status(agent_id, { explicit: false, auto_fetch_details: true })
        }, delay_ms)
    }

    private get_steady_probe_delay(status: AgentStatus): number {
        if (status === "error" || status === "partial") {
            return Math.min(this.health_interval_ms, HEALTH_RECOVERY_INTERVAL_MS)
        }
        return this.health_interval_ms
    }

    private dispose_caller(key: string): void {
        const entry = this.callers.get(key)
        if (!entry) return
        this.callers.delete(key)
        entry.caller.close()
    }

    private abort_agent_watchers(agent_id: string): void {
        const prefix = `${agent_id}:`
        for (const [key, controller] of Array.from(this.task_watchers.entries())) {
            if (key.startsWith(prefix)) {
                controller.abort()
                this.task_watchers.delete(key)
            }
        }
    }

    private has_watchers_for_agent(agent_id: string): boolean {
        const prefix = `${agent_id}:`
        for (const key of this.task_watchers.keys()) {
            if (key.startsWith(prefix)) return true
        }
        return false
    }

    private clear_agent_detail_requests(agent_id: string): void {
        this.metrics_requests.get(agent_id)?.abort()
        this.metrics_requests.delete(agent_id)
        this.tasks_requests.get(agent_id)?.abort()
        this.tasks_requests.delete(agent_id)
        this.abort_agent_watchers(agent_id)
    }

    private cleanup_agent_runtime(agent_id: string): void {
        const runtime = this.probes.get(agent_id)
        if (runtime) {
            if (runtime.timer) clearTimeout(runtime.timer)
            runtime.controller?.abort()
            this.probes.delete(agent_id)
        }
        this.clear_agent_detail_requests(agent_id)
    }

    private pause_all_timers(): void {
        for (const agent_id of this.probes.keys()) {
            this.clear_probe_timer(agent_id)
        }
        if (this.detail_timer) {
            clearInterval(this.detail_timer)
            this.detail_timer = null
        }
    }

    private resume_monitoring(poll_now: boolean): void {
        this.pause_all_timers()
        if (!this.is_monitoring || !this.is_page_visible()) return

        if (poll_now) {
            void this.refresh_all_agents(false)
        } else {
            for (const id of this.state.agent_ids) {
                const agent = this.state.agents[id]
                if (agent) {
                    this.schedule_next_probe(id, this.get_steady_probe_delay(agent.status))
                }
            }
        }

        this.detail_timer = setInterval(() => {
            void this.refresh_all_details()
        }, this.detail_interval_ms)
    }

    public add_agent(params: { name?: string; hub_url: string; token: string }): string {
        const id = `agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
        const name = params.name?.trim() || `Node ${this.state.agent_ids.length + 1}`
        const hub_url = params.hub_url.trim()
        const token = params.token.trim()

        const stored: StoredAgentEntity = { id, name, hub_url, token }
        agent_store.set(id, stored)

        const next_ids = [...this.state.agent_ids, id]
        order_store.set("agents", next_ids)

        const new_record = create_runtime_record(stored)
        this.update_state({
            agent_ids: next_ids,
            agents: { ...this.state.agents, [id]: new_record }
        })
        void this.refresh_agent(id)
        return id
    }

    public remove_agent(id: string): boolean {
        if (!this.state.agents[id]) return false

        this.cleanup_agent_runtime(id)
        this.dispose_caller(id)
        agent_store.delete(id)
        const next_ids = this.state.agent_ids.filter((item_id) => item_id !== id)
        order_store.set("agents", next_ids)

        const next_agents = { ...this.state.agents }
        delete next_agents[id]

        const next_notification = this.state.notification?.agent_id === id ? null : this.state.notification
        this.update_state({
            agent_ids: next_ids,
            agents: next_agents,
            notification: next_notification
        })
        return true
    }

    public update_agent(id: string, updates: Partial<Pick<AgentRecord, "name" | "hub_url" | "token">>): void {
        const existing = this.state.agents[id]
        if (!existing) return

        const updated_stored: StoredAgentEntity = {
            id,
            name: updates.name !== undefined ? updates.name.trim() : existing.name,
            hub_url: updates.hub_url !== undefined ? updates.hub_url.trim() : existing.hub_url,
            token: updates.token !== undefined ? updates.token.trim() : existing.token,
            node_id: existing.node_id
        }
        agent_store.set(id, updated_stored)

        const endpoint_changed = existing.hub_url !== updated_stored.hub_url || existing.token !== updated_stored.token
        if (endpoint_changed) {
            this.cleanup_agent_runtime(id)
            this.dispose_caller(id)
        }

        const updated_record: AgentRecord = endpoint_changed
            ? create_runtime_record(updated_stored)
            : {
                  ...existing,
                  ...updated_stored,
                  error: existing.status === "error" ? null : existing.error
              }

        this.update_state({
            agents: { ...this.state.agents, [id]: updated_record }
        })
        void this.refresh_agent(id)
    }

    public export_nodes_config(): string {
        const ordered = this.state.agent_ids
            .map((id) => this.state.agents[id])
            .filter((agent): agent is AgentRecord => Boolean(agent))
        return serialize_nodes_config(ordered)
    }

    public import_nodes_config(raw: string): { added: number; updated: number } {
        const entries = parse_nodes_config(raw)
        const next_ids = [...this.state.agent_ids]
        const next_agents = { ...this.state.agents }
        const existing_by_name = new Map<string, string>()

        for (const id of next_ids) {
            const existing = next_agents[id]
            if (existing && !existing_by_name.has(existing.name)) {
                existing_by_name.set(existing.name, id)
            }
        }

        let added = 0
        let updated = 0
        const touched_ids: string[] = []

        for (const item of entries) {
            const matched_id = existing_by_name.get(item.name)
            if (matched_id) {
                const existing = next_agents[matched_id]
                const endpoint_changed = existing.hub_url !== item.hub_url || existing.token !== item.token
                const stored: StoredAgentEntity = {
                    id: matched_id,
                    name: item.name,
                    hub_url: item.hub_url,
                    token: item.token,
                    node_id: endpoint_changed ? undefined : existing.node_id
                }
                agent_store.set(matched_id, stored)
                if (endpoint_changed) {
                    this.cleanup_agent_runtime(matched_id)
                    this.dispose_caller(matched_id)
                    next_agents[matched_id] = create_runtime_record(stored)
                } else {
                    next_agents[matched_id] = { ...existing, ...stored }
                }
                touched_ids.push(matched_id)
                updated += 1
            } else {
                const id = `agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
                const stored: StoredAgentEntity = {
                    id,
                    name: item.name,
                    hub_url: item.hub_url,
                    token: item.token
                }
                agent_store.set(id, stored)
                next_ids.push(id)
                next_agents[id] = create_runtime_record(stored)
                existing_by_name.set(item.name, id)
                touched_ids.push(id)
                added += 1
            }
        }

        order_store.set("agents", next_ids)
        this.update_state({
            agent_ids: next_ids,
            agents: next_agents
        })

        for (const id of touched_ids) {
            void this.refresh_agent(id)
        }

        return { added, updated }
    }

    public get_caller(agent_id: string): RexecCaller | null {
        const agent = this.state.agents[agent_id]
        if (!agent || !agent.hub_url) return null

        const cached = this.callers.get(agent_id)
        if (cached && cached.hub_url === agent.hub_url && cached.token === agent.token) {
            return cached.caller
        }
        cached?.caller.close()
        const caller = new RexecCaller({
            hub_url: agent.hub_url,
            token: agent.token,
            keep_alive: true
        })
        this.callers.set(agent_id, { hub_url: agent.hub_url, token: agent.token, caller })
        return caller
    }

    public dismiss_notification(): void {
        if (!this.state.notification) return
        this.update_state({ notification: null })
    }

    public async refresh_agent_status(
        agent_id: string,
        options?: { explicit?: boolean; auto_fetch_details?: boolean }
    ): Promise<HubStatus | null> {
        if (!agent_id) return null
        const agent = this.state.agents[agent_id]
        if (!agent) return null

        const explicit = options?.explicit ?? false
        const auto_fetch_details = options?.auto_fetch_details ?? true
        const runtime = this.get_probe_runtime(agent_id)

        this.clear_probe_timer(agent_id)

        if (!agent.hub_url) {
            runtime.controller?.abort()
            runtime.controller = null
            runtime.consecutive_failures = 0
            this.clear_agent_detail_requests(agent_id)

            const error_record: AgentRecord = {
                ...agent,
                status: "error",
                is_refreshing: false,
                channels: undefined,
                latency_ms: null,
                active_tasks: 0,
                metrics: null,
                metrics_updated_at: null,
                metrics_error: null,
                tasks: [],
                tasks_loaded: false,
                tasks_error: null,
                error: "Hub URL is empty"
            }
            this.update_state({
                agents: { ...this.state.agents, [agent_id]: error_record }
            })
            return null
        }

        const prev_status = agent.status
        const { hub_url, token } = agent

        runtime.controller?.abort()
        const controller = new AbortController()
        runtime.controller = controller
        if (explicit) {
            runtime.consecutive_failures = 0
        }

        if (explicit) {
            const next_status: AgentStatus = agent.status === "online" ? "online" : "checking"
            const checking_record: AgentRecord = {
                ...agent,
                status: next_status,
                is_refreshing: true,
                error: next_status === "checking" ? null : agent.error
            }
            this.update_state({
                agents: { ...this.state.agents, [agent_id]: checking_record }
            })
        }

        const caller = this.get_caller(agent_id)
        if (!caller) return null

        const start_time = performance.now()
        let timed_out = false
        const timer = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, HEALTH_TIMEOUT_MS)

        try {
            const status = await caller.get_status(controller.signal)
            if (runtime.controller !== controller || controller.signal.aborted) {
                return null
            }

            const latest = this.state.agents[agent_id]
            if (!latest || latest.hub_url !== hub_url || latest.token !== token) {
                return null
            }

            runtime.consecutive_failures = 0
            const latency = Math.round(performance.now() - start_time)
            const resolved_node_id = status.node_id || latest.node_id
            const next_status = derive_hub_status(status)

            if (status.node_id && status.node_id !== latest.node_id) {
                const stored = agent_store.get(agent_id)
                if (stored) {
                    agent_store.set(agent_id, { ...stored, node_id: status.node_id })
                }
            }

            if (next_status === "online") {
                const active_tasks = status.active_tasks ?? 0
                const updated_record: AgentRecord = {
                    ...latest,
                    node_id: resolved_node_id,
                    status: "online",
                    is_refreshing: false,
                    channels: status.channels,
                    latency_ms: latency,
                    active_tasks,
                    error: null,
                    last_checked_at: Date.now()
                }
                this.update_state({
                    agents: { ...this.state.agents, [agent_id]: updated_record }
                })

                if (auto_fetch_details) {
                    if (prev_status !== "online") {
                        void Promise.all([this.refresh_agent_metrics(agent_id), this.refresh_agent_tasks(agent_id)])
                    } else if (active_tasks > 0 && !this.has_watchers_for_agent(agent_id)) {
                        void this.refresh_agent_tasks(agent_id)
                    }
                }
            } else {
                this.clear_agent_detail_requests(agent_id)
                const offline_record: AgentRecord = {
                    ...latest,
                    node_id: resolved_node_id,
                    status: next_status,
                    is_refreshing: false,
                    channels: status.channels,
                    latency_ms: latency,
                    active_tasks: 0,
                    metrics: null,
                    metrics_updated_at: null,
                    metrics_error: null,
                    tasks: [],
                    tasks_loaded: false,
                    tasks_error: null,
                    error: null,
                    last_checked_at: Date.now()
                }
                this.update_state({
                    agents: { ...this.state.agents, [agent_id]: offline_record }
                })
            }

            this.schedule_next_probe(agent_id, this.get_steady_probe_delay(next_status))
            return status
        } catch (err) {
            if (runtime.controller !== controller || (controller.signal.aborted && !timed_out)) {
                return null
            }

            const latest = this.state.agents[agent_id]
            if (!latest || latest.hub_url !== hub_url || latest.token !== token) {
                return null
            }

            const message = timed_out ? "Request timed out" : err instanceof Error ? err.message : String(err)
            runtime.consecutive_failures += 1

            const should_confirm =
                is_transient_health_error(err, timed_out, message) &&
                runtime.consecutive_failures < HEALTH_FAILURE_THRESHOLD

            if (should_confirm) {
                logger.debug(
                    `Transient health check failure for agent [${latest.name}] (${runtime.consecutive_failures}/${HEALTH_FAILURE_THRESHOLD}), retrying`,
                    message
                )
                if (latest.is_refreshing) {
                    this.update_state({
                        agents: {
                            ...this.state.agents,
                            [agent_id]: { ...latest, is_refreshing: false }
                        }
                    })
                }
                this.schedule_next_probe(agent_id, HEALTH_RETRY_DELAY_MS)
                return null
            }

            logger.warn(`Health check failed for agent [${latest.name}]`, message)
            this.clear_agent_detail_requests(agent_id)

            const failed_record: AgentRecord = {
                ...latest,
                status: "error",
                is_refreshing: false,
                channels: undefined,
                latency_ms: null,
                active_tasks: 0,
                metrics: null,
                metrics_updated_at: null,
                metrics_error: null,
                tasks: [],
                tasks_loaded: false,
                tasks_error: null,
                error: message,
                last_checked_at: Date.now()
            }
            this.update_state({
                agents: { ...this.state.agents, [agent_id]: failed_record }
            })
            this.schedule_next_probe(agent_id, this.get_steady_probe_delay("error"))
            return null
        } finally {
            clearTimeout(timer)
            if (runtime.controller === controller) {
                runtime.controller = null
            }
        }
    }

    public async refresh_agent_metrics(agent_id: string): Promise<NodeMetrics | null> {
        const agent = this.state.agents[agent_id]
        if (!agent || agent.status !== "online") return null

        const caller = this.get_caller(agent_id)
        if (!caller) return null

        this.metrics_requests.get(agent_id)?.abort()
        const controller = new AbortController()
        this.metrics_requests.set(agent_id, controller)

        let timed_out = false
        const timer = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, DETAIL_TIMEOUT_MS)

        try {
            const metrics = await caller.get_metrics(controller.signal)
            if (this.metrics_requests.get(agent_id) !== controller) return null

            const latest = this.state.agents[agent_id]
            if (!latest || latest.status !== "online") return null

            this.update_state({
                agents: {
                    ...this.state.agents,
                    [agent_id]: {
                        ...latest,
                        metrics,
                        metrics_updated_at: Date.now(),
                        metrics_error: null
                    }
                }
            })
            return metrics
        } catch (err) {
            if (this.metrics_requests.get(agent_id) !== controller || (controller.signal.aborted && !timed_out)) {
                return null
            }
            const latest = this.state.agents[agent_id]
            if (!latest || latest.status !== "online") return null

            const message = timed_out ? "Request timed out" : err instanceof Error ? err.message : String(err)
            this.update_state({
                agents: {
                    ...this.state.agents,
                    [agent_id]: {
                        ...latest,
                        metrics_error: message
                    }
                }
            })
            return null
        } finally {
            clearTimeout(timer)
            if (this.metrics_requests.get(agent_id) === controller) {
                this.metrics_requests.delete(agent_id)
            }
        }
    }

    public async refresh_agent_tasks(agent_id: string): Promise<TaskInfo[]> {
        const agent = this.state.agents[agent_id]
        if (!agent || agent.status !== "online") return []

        const caller = this.get_caller(agent_id)
        if (!caller) return []

        this.tasks_requests.get(agent_id)?.abort()
        const controller = new AbortController()
        this.tasks_requests.set(agent_id, controller)

        let timed_out = false
        const timer = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, DETAIL_TIMEOUT_MS)

        try {
            const tasks = await caller.list_tasks(controller.signal)
            if (this.tasks_requests.get(agent_id) !== controller) return []

            const latest = this.state.agents[agent_id]
            if (!latest || latest.status !== "online") return []

            const running_count = tasks.filter((task) => task.status === "running").length
            this.update_state({
                agents: {
                    ...this.state.agents,
                    [agent_id]: {
                        ...latest,
                        tasks,
                        tasks_loaded: true,
                        tasks_error: null,
                        active_tasks: running_count
                    }
                }
            })
            this.watch_running_tasks(agent_id, tasks)
            return tasks
        } catch (err) {
            if (this.tasks_requests.get(agent_id) !== controller || (controller.signal.aborted && !timed_out)) {
                return []
            }
            const latest = this.state.agents[agent_id]
            if (!latest || latest.status !== "online") return []

            const message = timed_out ? "Request timed out" : err instanceof Error ? err.message : String(err)
            this.update_state({
                agents: {
                    ...this.state.agents,
                    [agent_id]: {
                        ...latest,
                        tasks_loaded: true,
                        tasks_error: message
                    }
                }
            })
            return []
        } finally {
            clearTimeout(timer)
            if (this.tasks_requests.get(agent_id) === controller) {
                this.tasks_requests.delete(agent_id)
            }
        }
    }

    private watch_running_tasks(agent_id: string, tasks: TaskInfo[]): void {
        const caller = this.get_caller(agent_id)
        if (!caller) return

        for (const task of tasks) {
            const watch_key = `${agent_id}:${task.task_id}`
            if (task.status !== "running" || this.task_watchers.has(watch_key)) {
                continue
            }
            const controller = new AbortController()
            this.task_watchers.set(watch_key, controller)
            void caller.wait_task(task.task_id, { signal: controller.signal }).then(
                (event) => {
                    if (this.task_watchers.get(watch_key) !== controller) return
                    this.task_watchers.delete(watch_key)
                    const current_agent = this.state.agents[agent_id]
                    if (!current_agent) return
                    const finished_task: TaskInfo = {
                        ...task,
                        status: "exited",
                        exit_code: event.code,
                        signal: event.signal ?? null,
                        ended_at: Date.now()
                    }
                    this.update_state({
                        notification: {
                            id: `${agent_id}:${task.task_id}:${Date.now()}`,
                            agent_id,
                            agent_name: current_agent.name,
                            task: finished_task,
                            exit_code: event.code,
                            signal: event.signal ?? null,
                            timestamp: Date.now()
                        }
                    })
                    void this.refresh_agent_tasks(agent_id)
                },
                () => {
                    if (this.task_watchers.get(watch_key) === controller) {
                        this.task_watchers.delete(watch_key)
                    }
                }
            )
        }
    }

    public async refresh_agent(agent_id: string): Promise<void> {
        await this.refresh_agent_status(agent_id, { explicit: true, auto_fetch_details: false })
        if (this.state.agents[agent_id]?.status === "online") {
            await Promise.all([this.refresh_agent_metrics(agent_id), this.refresh_agent_tasks(agent_id)])
        }
    }

    public async refresh_all_agents(explicit = true): Promise<void> {
        if (this.state.agent_ids.length === 0) return
        if (explicit) {
            this.update_state({ is_refreshing: true })
        }
        try {
            await Promise.allSettled(
                this.state.agent_ids.map((id) => this.refresh_agent_status(id, { explicit, auto_fetch_details: false }))
            )
            await this.refresh_all_details()
        } finally {
            if (explicit) {
                this.update_state({ is_refreshing: false })
            }
        }
    }

    public async refresh_all_details(): Promise<void> {
        const online_ids = this.state.agent_ids.filter((id) => this.state.agents[id]?.status === "online")
        if (online_ids.length === 0) return
        await Promise.allSettled(
            online_ids.flatMap((id) => [this.refresh_agent_metrics(id), this.refresh_agent_tasks(id)])
        )
    }

    public async refresh_all_tasks(): Promise<void> {
        const online_ids = this.state.agent_ids.filter((id) => this.state.agents[id]?.status === "online")
        if (online_ids.length === 0) return
        await Promise.allSettled(online_ids.map((id) => this.refresh_agent_tasks(id)))
    }

    public async start_detached_task(agent_id: string, cmd: string, cwd?: string): Promise<TaskInfo> {
        const caller = this.get_caller(agent_id)
        if (!caller) {
            throw new Error("Target node is unavailable")
        }
        const task = await caller.start_task({
            cmd,
            ...(cwd ? { cwd } : {})
        })
        await this.refresh_agent_tasks(agent_id)
        void this.refresh_agent_status(agent_id, { explicit: false, auto_fetch_details: false })
        return task
    }

    public async kill_task(agent_id: string, task_id: string): Promise<void> {
        const caller = this.get_caller(agent_id)
        if (!caller) {
            throw new Error("Target node is unavailable")
        }
        await caller.kill_task(task_id)
        await this.refresh_agent_tasks(agent_id)
        void this.refresh_agent_status(agent_id, { explicit: false, auto_fetch_details: false })
    }

    public start_auto_refresh(
        health_interval_ms = HEALTH_POLL_INTERVAL_MS,
        detail_interval_ms = DETAIL_POLL_INTERVAL_MS
    ): () => void {
        this.health_interval_ms = health_interval_ms
        this.detail_interval_ms = detail_interval_ms
        this.is_monitoring = true

        const handle_visibility_change = () => {
            if (!this.is_page_visible()) {
                this.pause_all_timers()
            } else {
                this.resume_monitoring(true)
            }
        }

        const handle_network_online = () => {
            if (this.is_monitoring && this.is_page_visible()) {
                this.resume_monitoring(true)
            }
        }

        this.resume_monitoring(true)
        if (typeof document !== "undefined") {
            document.addEventListener("visibilitychange", handle_visibility_change)
        }
        if (typeof window !== "undefined") {
            window.addEventListener("online", handle_network_online)
        }

        return () => {
            this.is_monitoring = false
            this.pause_all_timers()
            if (typeof document !== "undefined") {
                document.removeEventListener("visibilitychange", handle_visibility_change)
            }
            if (typeof window !== "undefined") {
                window.removeEventListener("online", handle_network_online)
            }
        }
    }
}

export const session_controller = new SessionController()

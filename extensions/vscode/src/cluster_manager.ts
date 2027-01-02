import * as vscode from "vscode"
import type { NodeMetrics, TaskInfo } from "@caller/sdk"
import type { CallerPool } from "./caller_pool"
import { get_refresh_interval_sec } from "./config"
import { count_running_tasks, describe_command, format_bytes, format_duration, format_ratio } from "./format"
import { H2StatusClient } from "./h2_client"
import type { NodeManager } from "./node_manager"
import type {
    AgentConnectionStatus,
    ClusterSummary,
    NodeHealthState,
    NodeSnapshot,
    RemoteNode,
    TaskItemData
} from "./types"

export type ClusterChangeScope = "nodes" | "health" | "metrics" | "tasks"

export interface ClusterChangeEvent {
    scopes: ReadonlySet<ClusterChangeScope>
    node_ids: ReadonlySet<string>
}

const HEALTH_TIMEOUT_MS = 5000
const DETAIL_POLL_INTERVAL_MS = 5000
const DETAIL_TIMEOUT_MS = 8000

const STATUS_SORT_RANK: Record<AgentConnectionStatus, number> = {
    connected: 0,
    checking: 1,
    disconnected: 2,
    error: 3
}

function is_same_health(a: NodeHealthState, b: NodeHealthState): boolean {
    return (
        a.status === b.status &&
        a.node_id === b.node_id &&
        a.active_tasks === b.active_tasks &&
        a.error_message === b.error_message
    )
}

function metrics_signature(metrics: NodeMetrics | null, error: string | null): string {
    if (!metrics) {
        return `null|${error ?? ""}`
    }
    const load = metrics.cpu.load_avg ? metrics.cpu.load_avg.map((v) => v.toFixed(2)).join("/") : ""
    const gpus = metrics.gpus
        .map(
            (gpu) =>
                `${gpu.index}:${gpu.name}:${Math.round(gpu.utilization_percent)}:${format_bytes(gpu.memory_used_bytes)}/${format_bytes(gpu.memory_total_bytes)}:${format_ratio(gpu.memory_used_bytes, gpu.memory_total_bytes)}:${gpu.temperature_celsius ?? ""}`
        )
        .join(",")
    const disks = metrics.disks
        .map(
            (disk) =>
                `${disk.mount}:${format_bytes(disk.used_bytes)}/${format_bytes(disk.total_bytes)}:${format_ratio(disk.used_bytes, disk.total_bytes)}`
        )
        .join(",")
    return [
        error ?? "",
        metrics.platform,
        format_duration(metrics.uptime_sec * 1000),
        Math.round(metrics.cpu.usage_percent),
        metrics.cpu.cores,
        load,
        format_bytes(metrics.memory.used_bytes),
        format_bytes(metrics.memory.total_bytes),
        format_ratio(metrics.memory.used_bytes, metrics.memory.total_bytes),
        gpus,
        disks
    ].join("|")
}

function tasks_signature(tasks: TaskInfo[], loaded: boolean, error: string | null): string {
    const items = tasks.map((task) =>
        [
            task.task_id,
            task.status,
            task.exit_code ?? "",
            task.signal ?? "",
            task.cmd,
            task.started_at,
            task.ended_at ?? ""
        ].join(":")
    )
    return `${loaded ? 1 : 0}|${error ?? ""}|${items.join(",")}`
}

function create_initial_snapshot(node: RemoteNode): NodeSnapshot {
    return {
        node,
        health: {
            status: "checking",
            active_tasks: 0
        },
        metrics: null,
        metrics_updated_at: 0,
        metrics_error: null,
        tasks: [],
        tasks_loaded: false,
        tasks_error: null
    }
}

export class ClusterManager implements vscode.Disposable {
    private readonly snapshots = new Map<string, NodeSnapshot>()
    private readonly order: string[] = []
    private readonly health_requests = new Map<string, AbortController>()
    private readonly metrics_requests = new Map<string, AbortController>()
    private readonly tasks_requests = new Map<string, AbortController>()
    private readonly task_watchers = new Map<string, AbortController>()
    private readonly last_tasks_signature = new Map<string, string>()
    private readonly visible_views = new Set<string>()

    private readonly change_emitter = new vscode.EventEmitter<ClusterChangeEvent>()
    public readonly on_did_change = this.change_emitter.event
    private readonly pending_scopes = new Set<ClusterChangeScope>()
    private readonly pending_node_ids = new Set<string>()
    private change_flush_scheduled = false
    private disposed = false

    private readonly h2_client = new H2StatusClient()
    private health_timer: NodeJS.Timeout | null = null
    private detail_timer: NodeJS.Timeout | null = null
    private window_focused = vscode.window.state.focused
    private readonly disposables: vscode.Disposable[] = []

    public constructor(
        private readonly node_manager: NodeManager,
        private readonly callers: CallerPool
    ) {
        this.sync_nodes(this.node_manager.get_nodes())

        this.disposables.push(
            this.node_manager.on_did_change_nodes((nodes) => {
                if (this.sync_nodes(nodes)) {
                    this.emit_change(["nodes"])
                    void this.refresh_all(false)
                }
            }),
            vscode.window.onDidChangeWindowState((state) => {
                const was_focused = this.window_focused
                this.window_focused = state.focused
                if (state.focused && !was_focused) {
                    this.sync_timers(true)
                } else if (!state.focused) {
                    this.clear_timers()
                }
            })
        )
    }

    public start(): void {
        this.sync_timers(true)
    }

    public set_view_visible(view_id: string, visible: boolean): void {
        const had_visible = this.visible_views.size > 0
        if (visible) {
            this.visible_views.add(view_id)
        } else {
            this.visible_views.delete(view_id)
        }
        const has_visible = this.visible_views.size > 0
        if (has_visible && !had_visible && this.window_focused) {
            this.reset_detail_timer()
            void this.refresh_details_for_online_nodes()
        } else if (!has_visible) {
            this.clear_detail_timer()
        }
    }

    public on_configuration_changed(): void {
        this.node_manager.notify_external_change()
        if (this.window_focused) {
            this.reset_health_timer()
        }
    }

    public get_snapshots(): NodeSnapshot[] {
        const list: NodeSnapshot[] = []
        for (const id of this.order) {
            const snap = this.snapshots.get(id)
            if (snap) {
                list.push(snap)
            }
        }
        const index_map = new Map(this.order.map((id, idx) => [id, idx]))
        return list.sort((a, b) => {
            const rank_diff = STATUS_SORT_RANK[a.health.status] - STATUS_SORT_RANK[b.health.status]
            if (rank_diff !== 0) {
                return rank_diff
            }
            return (index_map.get(a.node.id) ?? 0) - (index_map.get(b.node.id) ?? 0)
        })
    }

    public get_online_snapshots(): NodeSnapshot[] {
        return this.get_snapshots().filter((snap) => snap.health.status === "connected")
    }

    public get_snapshot(node_id: string): NodeSnapshot | undefined {
        return this.snapshots.get(node_id)
    }

    public get_summary(): ClusterSummary {
        let total_nodes = 0
        let online_nodes = 0
        let checking_nodes = 0
        let total_running_tasks = 0

        for (const snap of this.snapshots.values()) {
            total_nodes += 1
            if (snap.health.status === "connected") {
                online_nodes += 1
                total_running_tasks += count_running_tasks(snap)
            } else if (snap.health.status === "checking") {
                checking_nodes += 1
            }
        }

        return { total_nodes, online_nodes, checking_nodes, total_running_tasks }
    }

    public async refresh_all(explicit = true): Promise<void> {
        this.reset_health_timer()
        const node_ids = [...this.order]
        const fetch_details_after = this.has_visible_view() || explicit
        await Promise.all(node_ids.map((id) => this.poll_health(id, explicit, !fetch_details_after)))
        if (fetch_details_after) {
            await this.refresh_details_for_online_nodes()
        }
    }

    public async refresh_node(node_id: string): Promise<void> {
        await this.poll_health(node_id, true, false)
        const snap = this.snapshots.get(node_id)
        if (snap?.health.status === "connected") {
            await Promise.all([this.poll_metrics(node_id), this.poll_tasks(node_id)])
        }
    }

    public async refresh_tasks(): Promise<void> {
        const online_ids = this.get_online_snapshots().map((snap) => snap.node.id)
        await Promise.all(online_ids.map((id) => this.poll_tasks(id)))
    }

    public async refresh_metrics(): Promise<void> {
        const online_ids = this.get_online_snapshots().map((snap) => snap.node.id)
        await Promise.all(online_ids.map((id) => this.poll_metrics(id)))
    }

    public async run_detached_task(node: RemoteNode, cmd: string, cwd?: string): Promise<TaskInfo> {
        const task = await this.callers.get(node).start_task({
            cmd,
            ...(cwd ? { cwd } : {})
        })
        await this.poll_tasks(node.id)
        void this.poll_health(node.id, false)
        return task
    }

    public async kill_task(node: RemoteNode, task_id: string): Promise<void> {
        await this.callers.get(node).kill_task(task_id)
        await this.poll_tasks(node.id)
        void this.poll_health(node.id, false)
    }

    private has_visible_view(): boolean {
        return this.visible_views.size > 0
    }

    private emit_change(scopes: ClusterChangeScope[], node_id?: string): void {
        if (this.disposed) {
            return
        }
        for (const scope of scopes) {
            this.pending_scopes.add(scope)
        }
        if (node_id) {
            this.pending_node_ids.add(node_id)
        }
        if (this.change_flush_scheduled) {
            return
        }
        this.change_flush_scheduled = true
        queueMicrotask(() => {
            this.change_flush_scheduled = false
            if (this.disposed || this.pending_scopes.size === 0) {
                return
            }
            const event: ClusterChangeEvent = {
                scopes: new Set(this.pending_scopes),
                node_ids: new Set(this.pending_node_ids)
            }
            this.pending_scopes.clear()
            this.pending_node_ids.clear()
            this.change_emitter.fire(event)
        })
    }

    private sync_nodes(nodes: RemoteNode[]): boolean {
        let changed = false
        const prev_order = [...this.order]
        const next_ids = new Set(nodes.map((node) => node.id))
        for (const existing_id of Array.from(this.snapshots.keys())) {
            if (!next_ids.has(existing_id)) {
                this.cleanup_node_runtime(existing_id)
                this.snapshots.delete(existing_id)
                changed = true
            }
        }

        this.order.length = 0
        for (const node of nodes) {
            this.order.push(node.id)
            const existing = this.snapshots.get(node.id)
            if (
                !existing ||
                existing.node.hub_url !== node.hub_url ||
                existing.node.token !== node.token ||
                existing.node.name !== node.name ||
                existing.node.source !== node.source
            ) {
                this.cleanup_node_runtime(node.id)
                this.snapshots.set(node.id, create_initial_snapshot(node))
                changed = true
            } else {
                existing.node = node
            }
        }

        if (!changed && (prev_order.length !== this.order.length || prev_order.some((id, i) => id !== this.order[i]))) {
            changed = true
        }
        return changed
    }

    private cleanup_node_runtime(node_id: string): void {
        this.health_requests.get(node_id)?.abort()
        this.health_requests.delete(node_id)
        this.metrics_requests.get(node_id)?.abort()
        this.metrics_requests.delete(node_id)
        this.tasks_requests.get(node_id)?.abort()
        this.tasks_requests.delete(node_id)
        this.last_tasks_signature.delete(node_id)
        this.abort_node_watchers(node_id)
    }

    private sync_timers(poll_now: boolean): void {
        this.clear_timers()
        if (!this.window_focused) {
            return
        }
        this.reset_health_timer()
        if (this.has_visible_view()) {
            this.reset_detail_timer()
        }
        if (poll_now) {
            void this.refresh_all(false)
        }
    }

    private reset_health_timer(): void {
        this.clear_health_timer()
        if (!this.window_focused) {
            return
        }
        this.health_timer = setInterval(() => {
            const node_ids = [...this.order]
            void Promise.all(node_ids.map((id) => this.poll_health(id, false)))
        }, get_refresh_interval_sec() * 1000)
    }

    private clear_health_timer(): void {
        if (this.health_timer) {
            clearInterval(this.health_timer)
            this.health_timer = null
        }
    }

    private reset_detail_timer(): void {
        this.clear_detail_timer()
        if (!this.window_focused || !this.has_visible_view()) {
            return
        }
        this.detail_timer = setInterval(() => {
            void this.refresh_details_for_online_nodes()
        }, DETAIL_POLL_INTERVAL_MS)
    }

    private clear_detail_timer(): void {
        if (this.detail_timer) {
            clearInterval(this.detail_timer)
            this.detail_timer = null
        }
    }

    private clear_timers(): void {
        this.clear_health_timer()
        this.clear_detail_timer()
    }

    private async refresh_details_for_online_nodes(): Promise<void> {
        const online_ids = this.get_online_snapshots().map((snap) => snap.node.id)
        await Promise.all(online_ids.flatMap((id) => [this.poll_metrics(id), this.poll_tasks(id)]))
    }

    private async poll_health(node_id: string, explicit: boolean, auto_fetch_details = true): Promise<void> {
        const snap = this.snapshots.get(node_id)
        if (!snap) {
            return
        }

        const prev_status = snap.health.status
        this.health_requests.get(node_id)?.abort()

        const controller = new AbortController()
        this.health_requests.set(node_id, controller)

        if (explicit) {
            const next_health: NodeHealthState = {
                ...snap.health,
                status: "checking",
                error_message: undefined
            }
            const health_changed = !is_same_health(snap.health, next_health)
            snap.health = next_health
            if (health_changed) {
                this.emit_change(["health"], node_id)
            }
        }

        let timed_out = false
        const timeout_id = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, HEALTH_TIMEOUT_MS)

        try {
            const status = await this.h2_client.get_status(snap.node.hub_url, snap.node.token, controller.signal)
            if (this.health_requests.get(node_id) !== controller || controller.signal.aborted) {
                return
            }

            if (status.agent_connected) {
                const hub_active_tasks = status.active_tasks ?? 0
                const next_health: NodeHealthState = {
                    status: "connected",
                    node_id: status.node_id || "agent",
                    active_tasks: snap.tasks_loaded ? snap.health.active_tasks : hub_active_tasks,
                    last_checked: new Date()
                }
                const health_changed = !is_same_health(snap.health, next_health)
                snap.health = next_health
                if (health_changed) {
                    this.emit_change(["health"], node_id)
                }

                if (auto_fetch_details) {
                    if (prev_status !== "connected") {
                        if (this.has_visible_view()) {
                            void Promise.all([this.poll_metrics(node_id), this.poll_tasks(node_id)])
                        } else if (hub_active_tasks > 0) {
                            void this.poll_tasks(node_id)
                        }
                    } else if (hub_active_tasks > 0 && !this.has_watchers_for_node(node_id)) {
                        void this.poll_tasks(node_id)
                    }
                }
            } else {
                const next_health: NodeHealthState = {
                    status: "disconnected",
                    node_id: status.node_id,
                    active_tasks: 0,
                    last_checked: new Date()
                }
                const health_changed = !is_same_health(snap.health, next_health)
                snap.health = next_health
                const cleared = this.clear_node_details(snap)
                const scopes: ClusterChangeScope[] = []
                if (health_changed) {
                    scopes.push("health")
                }
                scopes.push(...cleared)
                if (scopes.length > 0) {
                    this.emit_change(scopes, node_id)
                }
            }
        } catch (err: unknown) {
            if (this.health_requests.get(node_id) !== controller || (controller.signal.aborted && !timed_out)) {
                return
            }
            const message = timed_out ? "Request timed out" : err instanceof Error ? err.message : String(err)
            const next_health: NodeHealthState = {
                status: "error",
                active_tasks: 0,
                error_message: message,
                last_checked: new Date()
            }
            const health_changed = !is_same_health(snap.health, next_health)
            snap.health = next_health
            const cleared = this.clear_node_details(snap)
            const scopes: ClusterChangeScope[] = []
            if (health_changed) {
                scopes.push("health")
            }
            scopes.push(...cleared)
            if (scopes.length > 0) {
                this.emit_change(scopes, node_id)
            }
        } finally {
            clearTimeout(timeout_id)
            if (this.health_requests.get(node_id) === controller) {
                this.health_requests.delete(node_id)
            }
        }
    }

    private clear_node_details(snap: NodeSnapshot): ClusterChangeScope[] {
        this.metrics_requests.get(snap.node.id)?.abort()
        this.metrics_requests.delete(snap.node.id)
        this.tasks_requests.get(snap.node.id)?.abort()
        this.tasks_requests.delete(snap.node.id)
        this.last_tasks_signature.delete(snap.node.id)
        this.abort_node_watchers(snap.node.id)
        const scopes: ClusterChangeScope[] = []
        if (snap.metrics !== null || snap.metrics_error !== null) {
            scopes.push("metrics")
        }
        if (snap.tasks.length > 0 || snap.tasks_loaded || snap.tasks_error !== null) {
            scopes.push("tasks")
        }
        snap.metrics = null
        snap.metrics_updated_at = 0
        snap.metrics_error = null
        snap.tasks = []
        snap.tasks_loaded = false
        snap.tasks_error = null
        return scopes
    }

    private async poll_metrics(node_id: string): Promise<void> {
        const snap = this.snapshots.get(node_id)
        if (!snap || snap.health.status !== "connected") {
            return
        }

        this.metrics_requests.get(node_id)?.abort()
        const controller = new AbortController()
        this.metrics_requests.set(node_id, controller)

        let timed_out = false
        const timer = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, DETAIL_TIMEOUT_MS)

        try {
            const metrics = await this.callers.get(snap.node).get_metrics(controller.signal)
            if (this.metrics_requests.get(node_id) !== controller) {
                return
            }
            const prev_sig = metrics_signature(snap.metrics, snap.metrics_error)
            snap.metrics = metrics
            snap.metrics_updated_at = Date.now()
            snap.metrics_error = null
            if (prev_sig !== metrics_signature(snap.metrics, snap.metrics_error)) {
                this.emit_change(["metrics"], node_id)
            }
        } catch (err: unknown) {
            if (this.metrics_requests.get(node_id) !== controller || (controller.signal.aborted && !timed_out)) {
                return
            }
            const prev_sig = metrics_signature(snap.metrics, snap.metrics_error)
            snap.metrics_error = timed_out ? "Request timed out" : err instanceof Error ? err.message : String(err)
            if (prev_sig !== metrics_signature(snap.metrics, snap.metrics_error)) {
                this.emit_change(["metrics"], node_id)
            }
        } finally {
            clearTimeout(timer)
            if (this.metrics_requests.get(node_id) === controller) {
                this.metrics_requests.delete(node_id)
            }
        }
    }

    private async poll_tasks(node_id: string): Promise<void> {
        const snap = this.snapshots.get(node_id)
        if (!snap || snap.health.status !== "connected") {
            return
        }

        this.tasks_requests.get(node_id)?.abort()
        const controller = new AbortController()
        this.tasks_requests.set(node_id, controller)

        let timed_out = false
        const timer = setTimeout(() => {
            timed_out = true
            controller.abort()
        }, DETAIL_TIMEOUT_MS)

        try {
            const tasks = await this.callers.get(snap.node).list_tasks(controller.signal)
            if (this.tasks_requests.get(node_id) !== controller) {
                return
            }
            const prev_sig = this.last_tasks_signature.get(node_id)
            const prev_running = count_running_tasks(snap)
            snap.tasks = tasks
            snap.tasks_loaded = true
            snap.tasks_error = null
            snap.health.active_tasks = tasks.filter((task) => task.status === "running").length
            const next_running = count_running_tasks(snap)
            this.watch_running_tasks(snap.node, tasks)

            const next_sig = tasks_signature(snap.tasks, snap.tasks_loaded, snap.tasks_error)
            const scopes: ClusterChangeScope[] = []
            if (prev_sig !== next_sig) {
                this.last_tasks_signature.set(node_id, next_sig)
                scopes.push("tasks")
            }
            if (prev_running !== next_running) {
                scopes.push("health")
            }
            if (scopes.length > 0) {
                this.emit_change(scopes, node_id)
            }
        } catch (err: unknown) {
            if (this.tasks_requests.get(node_id) !== controller || (controller.signal.aborted && !timed_out)) {
                return
            }
            const prev_sig = this.last_tasks_signature.get(node_id)
            snap.tasks_error = timed_out ? "Request timed out" : err instanceof Error ? err.message : String(err)
            snap.tasks_loaded = true
            const next_sig = tasks_signature(snap.tasks, snap.tasks_loaded, snap.tasks_error)
            if (prev_sig !== next_sig) {
                this.last_tasks_signature.set(node_id, next_sig)
                this.emit_change(["tasks"], node_id)
            }
        } finally {
            clearTimeout(timer)
            if (this.tasks_requests.get(node_id) === controller) {
                this.tasks_requests.delete(node_id)
            }
        }
    }

    private watch_running_tasks(node: RemoteNode, tasks: TaskInfo[]): void {
        const caller = this.callers.get(node)
        for (const task of tasks) {
            const watch_key = `${node.id}:${task.task_id}`
            if (task.status !== "running" || this.task_watchers.has(watch_key)) {
                continue
            }
            const controller = new AbortController()
            this.task_watchers.set(watch_key, controller)
            void caller.wait_task(task.task_id, { signal: controller.signal }).then(
                (event) => {
                    if (this.task_watchers.get(watch_key) !== controller) {
                        return
                    }
                    this.task_watchers.delete(watch_key)
                    this.notify_task_exit(node, task, event.code, event.signal ?? null)
                    void this.poll_tasks(node.id)
                },
                () => {
                    if (this.task_watchers.get(watch_key) === controller) {
                        this.task_watchers.delete(watch_key)
                    }
                }
            )
        }
    }

    private has_watchers_for_node(node_id: string): boolean {
        const prefix = `${node_id}:`
        for (const key of this.task_watchers.keys()) {
            if (key.startsWith(prefix)) {
                return true
            }
        }
        return false
    }

    private abort_node_watchers(node_id: string): void {
        const prefix = `${node_id}:`
        for (const [key, controller] of Array.from(this.task_watchers.entries())) {
            if (key.startsWith(prefix)) {
                controller.abort()
                this.task_watchers.delete(key)
            }
        }
    }

    private notify_task_exit(node: RemoteNode, task: TaskInfo, code: number | null, signal: string | null): void {
        const label = describe_command(task.cmd)
        const item: TaskItemData = {
            kind: "task",
            node,
            task: { ...task, status: "exited", exit_code: code, signal, ended_at: Date.now() }
        }

        let pick: Thenable<string | undefined>
        if (code === 0) {
            pick = vscode.window.showInformationMessage(`[${node.name}] Task finished: ${label}`, "Show Logs")
        } else if (code !== null) {
            pick = vscode.window.showWarningMessage(
                `[${node.name}] Task failed (exit code ${code}): ${label}`,
                "Show Logs"
            )
        } else {
            const by_signal = signal ? ` by ${signal}` : ""
            pick = vscode.window.showWarningMessage(`[${node.name}] Task terminated${by_signal}: ${label}`, "Show Logs")
        }
        void pick.then((choice) => {
            if (choice === "Show Logs") {
                void vscode.commands.executeCommand("rexec.showTaskLogs", item)
            }
        })
    }

    public dispose(): void {
        this.disposed = true
        this.pending_scopes.clear()
        this.pending_node_ids.clear()
        this.clear_timers()
        for (const controller of this.health_requests.values()) {
            controller.abort()
        }
        for (const controller of this.metrics_requests.values()) {
            controller.abort()
        }
        for (const controller of this.tasks_requests.values()) {
            controller.abort()
        }
        for (const controller of this.task_watchers.values()) {
            controller.abort()
        }
        this.health_requests.clear()
        this.metrics_requests.clear()
        this.tasks_requests.clear()
        this.last_tasks_signature.clear()
        this.task_watchers.clear()
        for (const d of this.disposables) {
            d.dispose()
        }
        this.h2_client.dispose()
        this.change_emitter.dispose()
    }
}

import type { NodeMetrics, TaskInfo } from "@caller/sdk"

export type AgentConnectionStatus = "checking" | "connected" | "disconnected" | "error"

export interface RemoteNode {
    id: string
    name: string
    hub_url: string
    token: string
    source: "config" | "workspace_env"
}

export interface NodeHealthState {
    status: AgentConnectionStatus
    node_id?: string
    active_tasks: number
    error_message?: string
    last_checked?: Date
}

export interface NodeSnapshot {
    node: RemoteNode
    health: NodeHealthState
    metrics: NodeMetrics | null
    metrics_updated_at: number
    metrics_error: string | null
    tasks: TaskInfo[]
    tasks_loaded: boolean
    tasks_error: string | null
}

export interface ClusterSummary {
    total_nodes: number
    online_nodes: number
    checking_nodes: number
    total_running_tasks: number
}

export interface PortForwardInfo {
    node_id: string
    node_name: string
    local_port: number
    remote_port: number
    active_connections: number
    created_at: Date
}

export interface NodeTreeItemData {
    kind: "node"
    node: RemoteNode
}

export interface TaskGroupItemData {
    kind: "task_group"
    node: RemoteNode
}

export interface TaskItemData {
    kind: "task"
    node: RemoteNode
    task: TaskInfo
}

export interface ForwardItemData {
    kind: "forward"
    forward: PortForwardInfo
}

export type NodeTargetArg = RemoteNode | NodeTreeItemData | TaskGroupItemData | string | undefined

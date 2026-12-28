import type { TaskInfo } from "@caller/sdk"

export type AgentConnectionStatus = "unconfigured" | "checking" | "connected" | "disconnected" | "error"

export interface RemoteNode {
    id: string
    name: string
    hub_url: string
    token: string
    source: "config" | "workspace_env"
}

export interface AgentStatusInfo {
    status: AgentConnectionStatus
    profile_id?: string
    profile_name?: string
    hub_url: string
    token?: string
    node_id?: string
    active_tasks?: number
    error_message?: string
    last_checked?: Date
}

export interface PortForwardInfo {
    local_port: number
    remote_port: number
    active_connections: number
    created_at: Date
}

export interface TaskNode {
    kind: "task"
    task: TaskInfo
}

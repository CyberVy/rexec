export type StreamType = "stdout" | "stderr"

export { ChannelDomain, TRANSFER_ID_BYTES, FORWARD_HEADER_BYTES, TRANSFER_HEADER_BYTES } from "@core/transport/framing"

export interface FileMetadata {
    path: string
    size: number
    mtime?: number
    mode?: number
    is_directory?: boolean
}

// ==========================================
// Core Session Messages
// ==========================================
export interface AgentRegisterMessage {
    type: "register"
    node_id?: string
    hostname?: string
}

export interface HubRegisteredMessage {
    type: "registered"
    node_id: string
}

export interface PingMessage {
    type: "ping"
}

export interface PongMessage {
    type: "pong"
}

// ==========================================
// Task Domain Messages (Remote Execution)
// ==========================================
export type TaskStatus = "running" | "exited"

export interface TaskInfo {
    task_id: string
    cmd: string
    cwd?: string
    status: TaskStatus
    started_at: number
    ended_at?: number
    exit_code: number | null
    signal?: string | null
    log_bytes: number
    log_truncated?: boolean
}

export interface TaskExecMessage {
    type: "task:exec"
    task_id: string
    cmd: string
    cwd?: string
    env?: Record<string, string>
    detach?: boolean
    timeout_ms?: number
}

export interface TaskStartedMessage {
    type: "task:started"
    task_id: string
    task: TaskInfo
}

export interface TaskStartErrorMessage {
    type: "task:start_error"
    task_id: string
    error: string
}

export interface TaskChunkMessage {
    type: "task:chunk"
    task_id: string
    stream: StreamType
    data: string
}

export interface TaskExitMessage {
    type: "task:exit"
    task_id: string
    code: number | null
    signal?: string | null
}

export interface TaskKillMessage {
    type: "task:kill"
    task_id: string
    signal?: string
    req_id?: string
}

export interface TaskKillResMessage {
    type: "task:kill_res"
    req_id: string
    task_id: string
    killed: boolean
    error?: string
}

export interface TaskListReqMessage {
    type: "task:list_req"
    req_id: string
}

export interface TaskListResMessage {
    type: "task:list_res"
    req_id: string
    tasks: TaskInfo[]
}

export interface TaskStatusReqMessage {
    type: "task:status_req"
    req_id: string
    task_id: string
}

export interface TaskStatusResMessage {
    type: "task:status_res"
    req_id: string
    task?: TaskInfo
    error?: string
}

export interface TaskLogsOpenMessage {
    type: "task:logs_open"
    stream_id: string
    task_id: string
    offset?: number
    tail?: number
    follow?: boolean
}

export interface TaskLogsCloseMessage {
    type: "task:logs_close"
    stream_id: string
}

export interface TaskLogsStartedMessage {
    type: "task:logs_started"
    stream_id: string
    offset: number
    truncated?: boolean
}

export interface TaskLogsChunkMessage {
    type: "task:logs_chunk"
    stream_id: string
    stream: StreamType
    data: string
    offset: number
}

export interface TaskLogsEndMessage {
    type: "task:logs_end"
    stream_id: string
    offset: number
    status: TaskStatus
    exit_code: number | null
    signal?: string | null
    truncated?: boolean
}

export interface TaskLogsErrorMessage {
    type: "task:logs_error"
    stream_id: string
    error: string
}

export interface TaskWaitOpenMessage {
    type: "task:wait_open"
    req_id: string
    task_id: string
}

export interface TaskWaitCloseMessage {
    type: "task:wait_close"
    req_id: string
}

export interface TaskWaitStartedMessage {
    type: "task:wait_started"
    req_id: string
}

export interface TaskWaitResMessage {
    type: "task:wait_res"
    req_id: string
    task_id: string
    code: number | null
    signal?: string | null
}

export interface TaskWaitErrorMessage {
    type: "task:wait_error"
    req_id: string
    error: string
}

export type AgentTaskMessage =
    | TaskStartedMessage
    | TaskStartErrorMessage
    | TaskChunkMessage
    | TaskExitMessage
    | TaskKillResMessage
    | TaskListResMessage
    | TaskStatusResMessage
    | TaskLogsStartedMessage
    | TaskLogsChunkMessage
    | TaskLogsEndMessage
    | TaskLogsErrorMessage
    | TaskWaitStartedMessage
    | TaskWaitResMessage
    | TaskWaitErrorMessage

// ==========================================
// Metrics Domain Messages (Node Resource Usage)
// ==========================================

export interface CpuMetrics {
    cores: number
    usage_percent: number
    load_avg?: [number, number, number]
}

export interface MemoryMetrics {
    total_bytes: number
    used_bytes: number
}

export interface DiskMetrics {
    mount: string
    total_bytes: number
    used_bytes: number
}

export interface GpuMetrics {
    index: number
    name: string
    utilization_percent: number
    memory_total_bytes: number
    memory_used_bytes: number
    temperature_celsius?: number
}

export interface NodeMetrics {
    platform: string
    uptime_sec: number
    cpu: CpuMetrics
    memory: MemoryMetrics
    disks: DiskMetrics[]
    gpus: GpuMetrics[]
}

export interface MetricsReqMessage {
    type: "metrics:req"
    req_id: string
}

export interface MetricsResMessage {
    type: "metrics:res"
    req_id: string
    metrics?: NodeMetrics
    error?: string
}

// ==========================================
// Transfer Domain Messages (File Transfer Signaling)
// ==========================================
export interface FilePullStartMessage {
    type: "file:pull_start"
    transfer_id: string
    path: string
    recursive?: boolean
    window_bytes?: number
}

export interface FilePullMetaMessage {
    type: "file:pull_meta"
    transfer_id: string
    meta: FileMetadata
}

export interface FilePullEndMessage {
    type: "file:pull_end"
    transfer_id: string
    sha256?: string
}

export interface FilePushStartMessage {
    type: "file:push_start"
    transfer_id: string
    path: string
    size: number
    mode?: number
    recursive?: boolean
    window_bytes?: number
}

export interface FilePushEndMessage {
    type: "file:push_end"
    transfer_id: string
    sha256?: string
}

export interface TransferCreditMessage {
    type: "transfer:credit"
    transfer_id: string
    bytes: number
}

export interface TransferErrorMessage {
    type: "transfer:error"
    transfer_id: string
    error: string
}

// ==========================================
// Forward Domain Messages (Port Forwarding Signaling)
// ==========================================
export interface ForwardOpenMessage {
    type: "forward:open"
    session_id: string
    conn_id: number
    remote_port: number
}

export interface ForwardCloseMessage {
    type: "forward:close"
    session_id: string
    conn_id: number
    reason?: string
}

export interface ForwardErrorMessage {
    type: "forward:error"
    session_id: string
    conn_id: number
    error: string
}

export interface ForwardSessionEndMessage {
    type: "forward:session_end"
    session_id: string
}

// ==========================================
// PTY Domain Messages (Interactive Terminal)
// ==========================================
export interface PtyOpenMessage {
    type: "pty:open"
    session_id: string
    file?: string
    args?: string[]
    cwd?: string
    cols: number
    rows: number
    term?: string
    orphan_ttl_ms?: number
    persistent?: boolean
}

export interface PtyResizeMessage {
    type: "pty:resize"
    session_id: string
    cols: number
    rows: number
}

export interface PtyCloseMessage {
    type: "pty:close"
    session_id: string
}

export type AgentChannelName = "pty" | "forward" | "exec" | "file"

export const AGENT_REPLACED_REASON = "Replaced by new connection"
export const AGENT_CHANNEL_REPLACED_REASON = "Replaced by channel reconnect"

/** Agent detaches the previous caller for a session with this reason when another caller takes it. */
export const PTY_CALLER_REPLACED_REASON = "Replaced by new connection"

export interface PtyDetachMessage {
    type: "pty:detach"
    session_id: string
}

export interface PtyAttachMessage {
    type: "pty:attach"
    session_id: string
    cols?: number
    rows?: number
    /** Caller's last received PTY byte offset for incremental resume. */
    offset?: number
}

/** How many of the following PTY bytes are a screen replay, not live output. */
export interface PtyReplayMessage {
    type: "pty:replay"
    session_id: string
    bytes: number
    /** Whether the caller must clear its terminal before applying the replay. */
    reset?: boolean
    /** Absolute byte offset where this replay begins (or current stream offset when bytes === 0). */
    offset?: number
}

export interface PtyExitMessage {
    type: "pty:exit"
    session_id: string
    code: number
    signal: number
}

export interface PtyErrorMessage {
    type: "pty:error"
    session_id: string
    error: string
}

export interface PtySessionInfo {
    session_id: string
    status: "attached" | "detached"
    command: string
    cwd?: string
    started_at: number
    detached_at?: number
    orphan_ttl_ms: number
    remaining_ttl_ms?: number
    buffered_bytes: number
    persistent: boolean
}

export interface PtyUpdateMessage {
    type: "pty:update"
    session_id: string
    persistent: boolean
    req_id?: string
}

export interface PtyUpdateResMessage {
    type: "pty:update_res"
    req_id: string
    session_id: string
    updated: boolean
    error?: string
}

export interface PtyKillMessage {
    type: "pty:kill"
    session_id: string
    req_id?: string
}

export interface PtyKillResMessage {
    type: "pty:kill_res"
    req_id: string
    session_id: string
    killed: boolean
    error?: string
}

export interface PtyDetachedMessage {
    type: "pty:detached"
    session_id: string
    reason: string
}

export interface PtyListReqMessage {
    type: "pty:list_req"
    req_id: string
}

export interface PtyListResMessage {
    type: "pty:list_res"
    req_id: string
    sessions: PtySessionInfo[]
}

export interface HubStatusMessage {
    type: "hub:status"
    agent_connected: boolean
}

export interface HubAgentOnlineMessage {
    type: "hub:agent_online"
}

export interface HubAgentOfflineMessage {
    type: "hub:agent_offline"
}

export interface ClientCloseMessage {
    type: "client:close"
}

// ==========================================
// Message Unions
// ==========================================
export type AgentToHubMessage =
    | AgentRegisterMessage
    | AgentTaskMessage
    | PingMessage
    | PongMessage
    | MetricsResMessage
    | FilePullMetaMessage
    | FilePullEndMessage
    | FilePushEndMessage
    | TransferCreditMessage
    | TransferErrorMessage
    | ForwardCloseMessage
    | ForwardErrorMessage
    | PtyExitMessage
    | PtyErrorMessage
    | PtyReplayMessage
    | PtyDetachedMessage
    | PtyListResMessage
    | PtyKillResMessage
    | PtyUpdateResMessage

export type HubToAgentMessage =
    | HubRegisteredMessage
    | ClientCloseMessage
    | TaskExecMessage
    | TaskKillMessage
    | TaskListReqMessage
    | TaskStatusReqMessage
    | TaskLogsOpenMessage
    | TaskLogsCloseMessage
    | TaskWaitOpenMessage
    | TaskWaitCloseMessage
    | PingMessage
    | PongMessage
    | MetricsReqMessage
    | FilePullStartMessage
    | FilePushStartMessage
    | FilePushEndMessage
    | TransferCreditMessage
    | TransferErrorMessage
    | ForwardOpenMessage
    | ForwardCloseMessage
    | ForwardSessionEndMessage
    | PtyOpenMessage
    | PtyResizeMessage
    | PtyCloseMessage
    | PtyKillMessage
    | PtyDetachMessage
    | PtyAttachMessage
    | PtyListReqMessage
    | PtyUpdateMessage

// ==========================================
// HTTP API Route Manifest & Registry (SSOT)
// ==========================================
export const HUB_ROUTES = {
    HEALTH: { path: "/health", method: "GET" },
    METRICS: { path: "/metrics", method: "GET" },
    EXEC: { path: "/exec", method: "POST" },
    EXEC_KILL: { path: "/exec/kill", method: "POST" },
    TASK_LIST: { path: "/task/list", method: "GET" },
    TASK_STATUS: { path: "/task/status", method: "GET" },
    TASK_LOGS: { path: "/task/logs", method: "GET" },
    TASK_WAIT: { path: "/task/wait", method: "GET" },
    TASK_KILL: { path: "/task/kill", method: "POST" },
    FILE_PULL: { path: "/file/pull", method: "GET" },
    FILE_PUSH: { path: "/file/push", method: "POST" },
    WS_AGENT_PTY: { path: "/ws/agent/pty", method: "WS" },
    WS_AGENT_FORWARD: { path: "/ws/agent/forward", method: "WS" },
    WS_AGENT_EXEC: { path: "/ws/agent/exec", method: "WS" },
    WS_AGENT_FILE: { path: "/ws/agent/file", method: "WS" },
    WS_FORWARD: { path: "/ws/forward", method: "WS" },
    WS_PTY: { path: "/ws/pty", method: "WS" }
} as const

export type HubRouteKey = keyof typeof HUB_ROUTES
export type HubRoutePath = (typeof HUB_ROUTES)[HubRouteKey]["path"]

// ==========================================
// HTTP API Contracts (Hub Endpoints)
// ==========================================

export interface ApiSuccessResponse {
    status: "ok"
}

export interface ApiErrorResponse {
    error: string
}

export interface HubChannelHealth {
    pty: boolean
    forward: boolean
    exec: boolean
    file: boolean
}

// 1. /health
export interface HubHealthResponse {
    status: "ok"
    agent_connected: boolean
    active_tasks: number
    node_id?: string
    connected_agents?: number
    channels?: HubChannelHealth
}

export type HubStatus = HubHealthResponse

// 2. /exec, /exec/kill & /task/*
export interface ExecRequestPayload {
    cmd: string
    cwd?: string
    env?: Record<string, string>
    timeout_ms?: number
    detach?: boolean
}

export interface ExecDetachedResponse {
    task_id: string
    task: TaskInfo
}

export interface TaskListResponse {
    tasks: TaskInfo[]
}

export interface TaskStatusResponse {
    task: TaskInfo
}

export interface TaskKillRequestPayload {
    task_id: string
    signal?: string
}

export interface TaskKillResponse {
    status: "ok"
}

export interface TaskLogsChunkEvent {
    stream: StreamType
    data: string
    offset: number
}

export interface TaskLogsDoneEvent {
    offset: number
    status: TaskStatus
    exit_code: number | null
    signal?: string | null
    truncated?: boolean
}

export interface TaskWaitExitEvent {
    code: number | null
    signal?: string | null
}

export interface ExecStartEvent {
    type: "start"
    task_id: string
}

export interface SseChunkEvent {
    type: "stdout" | "stderr"
    data: string
}

export interface SseExitEvent {
    type: "exit"
    code: number
    signal?: string | null
}

export interface SseErrorEvent {
    type: "error"
    message: string
}

export interface ExecKillRequestPayload {
    task_id: string
}

export interface ExecKillResponse {
    status: "ok"
}

// 3. /file/push
export interface FilePushResponse {
    status: "ok"
    size: number
    sha256?: string
}

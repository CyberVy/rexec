export interface CallerOptions {
    hub_url: string
    token: string
    keep_alive?: boolean
}

export { HUB_ROUTES } from "@core/protocol"
export type {
    AgentChannelName,
    ApiErrorResponse,
    ApiSuccessResponse,
    ExecDetachedResponse,
    ExecKillRequestPayload,
    ExecKillResponse,
    ExecRequestPayload,
    FilePushResponse,
    HubChannelHealth,
    CpuMetrics,
    DiskMetrics,
    GpuMetrics,
    MemoryMetrics,
    NodeMetrics,
    HubHealthResponse,
    HubRouteKey,
    HubRoutePath,
    HubStatus,
    PtySessionInfo,
    StreamType,
    TaskInfo,
    TaskKillRequestPayload,
    TaskKillResponse,
    TaskListResponse,
    TaskLogsDoneEvent,
    TaskStatus,
    TaskStatusResponse,
    TaskWaitExitEvent
} from "@core/protocol"

export interface PtyOptions {
    session_id?: string
    offset?: number
    file?: string
    args?: string[]
    cwd?: string
    cols?: number
    rows?: number
    term?: string
    orphan_ttl_ms?: number
    persistent?: boolean
    signal?: AbortSignal
}

export interface ExecOptions {
    cmd: string
    cwd?: string
    env?: Record<string, string>
    timeout_ms?: number
    signal?: AbortSignal
}

export interface ExecDetachedOptions {
    cmd: string
    cwd?: string
    env?: Record<string, string>
    timeout_ms?: number
    signal?: AbortSignal
}

export interface TaskLogsOptions {
    offset?: number
    tail?: number
    follow?: boolean
    signal?: AbortSignal
}

export type {
    ProgressInfo,
    FileSource,
    FileSink,
    PullOptions,
    PushOptions,
    PullResult,
    PushResult,
    TransferSource,
    TransferSink
} from "@core/file/types"

import { HUB_ROUTES } from "@core/protocol"

/** Caller sockets ping about every 20s. Past this, the caller is gone even if the socket never closed. */
export const CALLER_IDLE_MS = 120_000

export function get_cors_headers(request?: Request): Record<string, string> {
    const origin = request?.headers.get("Origin")
    return {
        "Access-Control-Allow-Origin": origin || "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS, HEAD",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With, Accept",
        "Access-Control-Max-Age": "86400"
    }
}

const AUTHENTICATED_PATHS = new Set<string>([
    HUB_ROUTES.WS_AGENT_PTY.path,
    HUB_ROUTES.WS_AGENT_FORWARD.path,
    HUB_ROUTES.WS_AGENT_EXEC.path,
    HUB_ROUTES.WS_AGENT_FILE.path,
    HUB_ROUTES.EXEC.path,
    HUB_ROUTES.EXEC_KILL.path,
    HUB_ROUTES.METRICS.path,
    HUB_ROUTES.TASK_LIST.path,
    HUB_ROUTES.TASK_STATUS.path,
    HUB_ROUTES.TASK_KILL.path,
    HUB_ROUTES.WS_PTY.path,
    HUB_ROUTES.WS_FORWARD.path,
    HUB_ROUTES.WS_EXEC.path,
    HUB_ROUTES.WS_FILE.path
])

export function missing_token_response(request: Request): Response | null {
    const url = new URL(request.url)
    if (!AUTHENTICATED_PATHS.has(url.pathname)) {
        return null
    }
    if (extract_token(request, url)) {
        return null
    }
    return new Response("Missing authorization token", {
        status: 401,
        headers: get_cors_headers(request)
    })
}

export function accepted_token(request: Request, url: URL): string {
    const token = extract_token(request, url)
    if (!token) {
        throw new Error("Missing authorization token")
    }
    return token
}

export function extract_token(request: Request, url: URL): string | null {
    const query_token = url.searchParams.get("token")
    const auth_header = request.headers.get("Authorization")
    let bearer_token: string | null = null
    if (auth_header) {
        bearer_token = auth_header.replace(/^Bearer\s+/i, "")
    }
    const token = query_token?.trim() || bearer_token?.trim()
    return token || null
}

export function read_ws_bytes(data: unknown, on_bytes: (bytes: Uint8Array) => void): void {
    if (data instanceof ArrayBuffer) {
        on_bytes(new Uint8Array(data))
        return
    }
    if (ArrayBuffer.isView(data)) {
        on_bytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
        return
    }
    if (data && typeof (data as Blob).arrayBuffer === "function") {
        void (data as Blob).arrayBuffer().then((ab) => on_bytes(new Uint8Array(ab)))
    }
}

import { Terminal } from "@xterm/xterm"
import { BaseController } from "@/infra/base_controller"
import { consola } from "consola"
import { type PtyConnection, type PtySessionInfo } from "@caller/sdk"
import {
    DARK_TERMINAL_THEME,
    LIGHT_TERMINAL_THEME,
    extract_buffer_plain_text,
    format_paste_payload,
    format_sgr_wheel_sequence,
    map_keyboard_event_to_pty,
    TerminalSnapshotCache,
    type TerminalBufferSnapshot,
    type TerminalKeyEventLike
} from "@/core/terminal_buffer"
import { fetch_workspace_entries, parse_osc7_path, resolve_parent_path, type WorkspaceEntry } from "@/core/workspace"
import { get_online_agents, session_controller } from "./session_controller"

const logger = consola.withTag("PtyController")
const TERMINAL_SCROLLBACK = 2000

export type PtyStatus = "disconnected" | "connecting" | "connected" | "exited" | "error"

export interface PtyState {
    node_id: string | null
    status: PtyStatus
    session_id: string | null
    cwd: string | null
    exit_code: number | null
    error: string | null
    cols: number
    rows: number
    sessions: PtySessionInfo[]
    is_listing: boolean
    dir_path: string | null
    dir_entries: WorkspaceEntry[]
    is_loading_dir: boolean
    dir_error: string | null
}

interface ConnectOptions {
    node_id?: string
    session_id?: string
    file?: string
    args?: string[]
    cwd?: string
    cols?: number
    rows?: number
    term?: string
}

function pick_default_node_id(): string | null {
    const online = get_online_agents(session_controller.state)
    if (online.length > 0) return online[0].id
    return session_controller.state.agent_ids[0] ?? null
}

export class PtyController extends BaseController<PtyState> {
    private connection: PtyConnection | null = null
    private unsubscribes: Array<() => void> = []
    private dir_abort_controller: AbortController | null = null
    private last_options: ConnectOptions | null = null
    private has_explicit_node = false

    private terminal: Terminal | null = null
    private cursor_visible = true
    private replay_writes = 0
    private pending_resets = 0
    private snapshot_cache = new TerminalSnapshotCache()

    private last_session_sync_key: string

    constructor() {
        super()
        this._state = {
            node_id: pick_default_node_id(),
            status: "disconnected",
            session_id: null,
            cwd: null,
            exit_code: null,
            error: null,
            cols: 80,
            rows: 24,
            sessions: [],
            is_listing: false,
            dir_path: null,
            dir_entries: [],
            is_loading_dir: false,
            dir_error: null
        }
        this.last_session_sync_key = this.get_session_sync_key()

        const sync_from_session_controller = () => {
            const current_id = this.state.node_id
            const current_agent = current_id ? session_controller.state.agents[current_id] : undefined

            // Handle removed node or auto-select an online node while disconnected
            if (current_id && !current_agent) {
                this.has_explicit_node = false
                this.reset_for_node_switch(pick_default_node_id())
            } else if (!current_id) {
                const fallback_id = pick_default_node_id()
                if (fallback_id) {
                    this.update_state({ node_id: fallback_id })
                }
            } else if (
                !this.has_explicit_node &&
                this.state.status === "disconnected" &&
                current_agent?.status !== "online"
            ) {
                const online = get_online_agents(session_controller.state)
                if (online.length > 0 && online[0].id !== current_id) {
                    this.reset_for_node_switch(online[0].id)
                }
            }

            const next_key = this.get_session_sync_key()
            if (next_key === this.last_session_sync_key) return
            this.last_session_sync_key = next_key

            const target_agent = this.state.node_id ? session_controller.state.agents[this.state.node_id] : undefined
            if (!target_agent || !target_agent.hub_url || target_agent.status !== "online") {
                if (this.state.sessions.length > 0 || this.state.is_listing) {
                    this.update_state({ sessions: [], is_listing: false })
                }
                return
            }

            void this.refresh_sessions()
            if (!this.state.cwd) {
                void this.load_directory()
            }
        }

        session_controller.addEventListener("change", sync_from_session_controller)
    }

    private get_session_sync_key(): string {
        const node_id = this.state.node_id ?? ""
        const agent = node_id ? session_controller.state.agents[node_id] : undefined
        return `${node_id}:${agent?.hub_url ?? ""}:${agent?.status === "online"}`
    }

    private reset_for_node_switch(next_node_id: string | null): void {
        this.teardown_connection("detach")
        if (this.dir_abort_controller) {
            this.dir_abort_controller.abort()
            this.dir_abort_controller = null
        }
        this.last_options = null
        if (this.terminal) {
            this.reset_terminal()
        }
        this.update_state({
            node_id: next_node_id,
            status: "disconnected",
            session_id: null,
            cwd: null,
            exit_code: null,
            error: null,
            sessions: [],
            is_listing: false,
            dir_path: null,
            dir_entries: [],
            is_loading_dir: false,
            dir_error: null
        })
    }

    public select_node(node_id: string, options?: { auto_connect?: boolean }): void {
        if (!session_controller.state.agents[node_id]) return
        this.has_explicit_node = true
        if (node_id !== this.state.node_id) {
            this.reset_for_node_switch(node_id)
            this.last_session_sync_key = this.get_session_sync_key()
            const target = session_controller.state.agents[node_id]
            if (target?.status === "online") {
                void this.refresh_sessions()
                void this.load_directory()
            }
        }
        if (options?.auto_connect) {
            void this.connect({ node_id })
        }
    }

    private ensure_terminal(): Terminal {
        if (this.terminal) return this.terminal

        // Headless VT100/ANSI state machine; all DOM rendering is handled by TerminalSurface.
        const term = new Terminal({
            scrollback: TERMINAL_SCROLLBACK
        })
        this.terminal = term
        this.cursor_visible = true

        term.onData((data) => {
            if (this.replay_writes > 0) return
            this.send(data)
        })

        term.onResize(({ cols, rows }) => {
            this.snapshot_cache.invalidate()
            this.update_state({ cols, rows })
            this.connection?.resize(cols, rows)
            this.dispatchEvent(new Event("output"))
        })

        // Wire OSC 7 current working directory notifications
        term.parser.registerOscHandler(7, (data) => {
            if (this.pending_resets > 0) return true
            this.update_cwd_from_osc7(data)
            return true
        })

        // Track DECTCEM cursor visibility so TUIs hiding the cursor don't leave a ghost block.
        term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
            if (params.includes(25)) this.cursor_visible = false
            return false
        })
        term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
            if (params.includes(25)) this.cursor_visible = true
            return false
        })

        term.onWriteParsed(() => {
            this.dispatchEvent(new Event("output"))
        })

        term.buffer.onBufferChange(() => {
            this.dispatchEvent(new Event("buffer_switch"))
        })

        return term
    }

    private write_pty_output(bytes: Uint8Array, replay_bytes: number): void {
        const term = this.ensure_terminal()
        // Replay is a transcript. Parsing it makes xterm answer old queries, and
        // those answers are delivered on the same channel as keystrokes.
        if (replay_bytes <= 0) {
            term.write(bytes)
            return
        }
        const replay = replay_bytes === bytes.byteLength ? bytes : bytes.subarray(0, replay_bytes)
        const rest = replay_bytes === bytes.byteLength ? null : bytes.subarray(replay_bytes)
        this.replay_writes += 1
        term.write(replay, () => {
            this.replay_writes -= 1
        })
        if (rest && rest.byteLength > 0) term.write(rest)
    }

    private reset_terminal(): void {
        const term = this.ensure_terminal()
        this.pending_resets += 1
        this.cursor_visible = true
        term.reset()
        this.snapshot_cache.invalidate()
        // Barrier in WriteBuffer so trailing queued chunks and incomplete escape states clear before new session output.
        term.write("\x18\x1bc", () => {
            this.pending_resets -= 1
        })
        this.dispatchEvent(new Event("reset"))
    }

    public async refresh_sessions(): Promise<PtySessionInfo[]> {
        const target_node_id = this.state.node_id
        const caller = target_node_id ? session_controller.get_caller(target_node_id) : null
        if (!target_node_id || !caller) {
            this.update_state({ sessions: [], is_listing: false })
            return []
        }

        this.update_state({ is_listing: true })
        try {
            const sessions = await caller.list_ptys()
            if (this.state.node_id !== target_node_id) return []
            const active_session = sessions.find((s) => s.session_id === this.state.session_id)
            const next_cwd = active_session?.cwd ?? this.state.cwd
            this.update_state({
                sessions,
                is_listing: false,
                cwd: next_cwd
            })
            return sessions
        } catch (err) {
            if (this.state.node_id !== target_node_id) return []
            logger.warn("Failed to list PTY sessions", err)
            this.update_state({ is_listing: false })
            return []
        }
    }

    private update_cwd_from_osc7(osc_data: string): void {
        const parsed = parse_osc7_path(osc_data)
        if (!parsed || parsed === this.state.cwd) return
        this.update_state({ cwd: parsed })
    }

    public async load_directory(target_path?: string): Promise<void> {
        const target_node_id = this.state.node_id
        const caller = target_node_id ? session_controller.get_caller(target_node_id) : null
        if (!target_node_id || !caller) {
            this.update_state({
                is_loading_dir: false,
                dir_error: "No node selected"
            })
            return
        }

        if (this.dir_abort_controller) {
            this.dir_abort_controller.abort()
        }
        this.dir_abort_controller = new AbortController()
        const signal = this.dir_abort_controller.signal

        const requested_path = target_path ?? this.state.dir_path ?? this.state.cwd ?? undefined
        this.update_state({
            is_loading_dir: true,
            dir_error: null,
            ...(target_path ? { dir_path: target_path } : {})
        })

        try {
            const snapshot = await fetch_workspace_entries(caller, requested_path, signal)
            if (this.state.node_id !== target_node_id || signal.aborted) return
            this.update_state({
                dir_path: snapshot.resolved_cwd,
                dir_entries: snapshot.entries,
                is_loading_dir: false,
                dir_error: null,
                cwd: this.state.cwd ?? snapshot.resolved_cwd
            })
        } catch (err) {
            if (signal.aborted || this.state.node_id !== target_node_id) return
            const message = err instanceof Error ? err.message : String(err)
            logger.warn("Failed to load workspace directory", message)
            this.update_state({
                is_loading_dir: false,
                dir_error: message
            })
        } finally {
            if (this.dir_abort_controller?.signal === signal) {
                this.dir_abort_controller = null
            }
        }
    }

    public async navigate_parent_directory(): Promise<void> {
        const current = this.state.dir_path || this.state.cwd || "/"
        const parent = resolve_parent_path(current)
        await this.load_directory(parent)
    }

    public cd_to_directory(target_path: string): void {
        if (!target_path) return
        const escaped = target_path.replace(/'/g, "'\\''")
        this.send(`cd -- '${escaped}'\r`)
        this.update_state({
            cwd: target_path,
            dir_path: target_path
        })
    }

    public async kill_session(session_id: string): Promise<void> {
        const caller = this.state.node_id ? session_controller.get_caller(this.state.node_id) : null
        if (!caller) return
        try {
            await caller.kill_pty(session_id)
        } catch (err) {
            logger.error("Failed to kill PTY session", err)
        }
        if (session_id === this.state.session_id) {
            this.disconnect()
        }
        await this.refresh_sessions()
    }

    public async set_session_persistent(session_id: string, persistent: boolean): Promise<void> {
        const caller = this.state.node_id ? session_controller.get_caller(this.state.node_id) : null
        if (!caller) return
        try {
            await caller.set_pty_persistent(session_id, persistent)
        } catch (err) {
            logger.error("Failed to update PTY session persistent state", err)
        }
        await this.refresh_sessions()
    }

    public async switch_session(session_id: string): Promise<void> {
        await this.open_connection({ ...this.last_options, session_id })
    }

    public async new_session(): Promise<void> {
        await this.open_connection({ ...this.last_options, session_id: undefined }, { force_new: true })
    }

    public async connect(options?: ConnectOptions): Promise<void> {
        await this.open_connection(options)
    }

    private async open_connection(options?: ConnectOptions, config?: { force_new?: boolean }): Promise<void> {
        const force_new = Boolean(config?.force_new)
        const requested_node_id = options?.node_id ?? this.state.node_id ?? pick_default_node_id()
        if (options?.node_id && options.node_id !== this.state.node_id) {
            this.has_explicit_node = true
            this.reset_for_node_switch(options.node_id)
            this.last_session_sync_key = this.get_session_sync_key()
        }

        this.teardown_connection("detach")
        this.last_options = options ?? this.last_options

        const caller = requested_node_id ? session_controller.get_caller(requested_node_id) : null
        if (!requested_node_id || !caller) {
            this.update_state({
                node_id: requested_node_id,
                status: "error",
                error: "No remote node selected"
            })
            return
        }

        const cols = options?.cols ?? this.state.cols
        const rows = options?.rows ?? this.state.rows
        const session_id = force_new ? undefined : (options?.session_id ?? this.state.session_id ?? undefined)
        const next_cwd = session_id
            ? (this.state.sessions.find((s) => s.session_id === session_id)?.cwd ?? null)
            : (options?.cwd ?? null)

        if (this.dir_abort_controller) {
            this.dir_abort_controller.abort()
            this.dir_abort_controller = null
        }

        this.update_state({
            node_id: requested_node_id,
            status: "connecting",
            session_id: session_id ?? null,
            cwd: next_cwd,
            dir_path: null,
            dir_entries: [],
            is_loading_dir: false,
            dir_error: null,
            exit_code: null,
            error: null,
            cols,
            rows
        })

        // Clear immediately on user-initiated switch/connect so stale output does not linger while connecting.
        this.reset_terminal()

        const connection = caller.connect_pty({
            session_id,
            file: options?.file || this.last_options?.file,
            args: options?.args ?? this.last_options?.args,
            cwd: options?.cwd ?? this.last_options?.cwd,
            cols,
            rows,
            term: options?.term || this.last_options?.term || "xterm-256color"
        })
        this.connection = connection

        let had_connected = false
        const unsub_data = connection.on_data((bytes, replay_bytes) => {
            if (this.connection !== connection) return
            this.write_pty_output(bytes, replay_bytes)
        })
        const unsub_reset = connection.on_reset(() => {
            if (this.connection !== connection) return
            this.reset_terminal()
        })
        const unsub_status = connection.on_status((event) => {
            if (this.connection !== connection) return
            if (event.status === "connecting") {
                logger.info(`Scheduling PTY reconnect (attempt ${event.attempt ?? 1})`)
                this.update_state({ status: "connecting" })
                void this.refresh_sessions()
                return
            }
            if (event.status === "connected") {
                had_connected = true
                this.update_state({
                    status: "connected",
                    session_id: event.session_id,
                    error: null
                })
                void this.refresh_sessions()
                return
            }
            if (event.status === "exited") {
                logger.info("PTY session exited", { code: event.exit_code })
                this.teardown_connection("detach")
                this.update_state({
                    status: "exited",
                    exit_code: event.exit_code ?? null
                })
                void this.refresh_sessions()
                return
            }
            if (event.status === "error") {
                const message = event.error ?? "PTY session failed"
                if (had_connected) logger.warn("PTY session disconnected", message)
                else logger.error("Failed to connect PTY session", message)
                this.teardown_connection("detach")
                this.update_state({
                    status: "error",
                    error: message
                })
                void this.refresh_sessions()
            }
        })

        this.unsubscribes = [unsub_data, unsub_reset, unsub_status]
        await connection.ready.catch(() => {})
    }

    private teardown_connection(action: "detach" | "close"): void {
        for (const unsub of this.unsubscribes.splice(0)) {
            unsub()
        }
        const current = this.connection
        this.connection = null
        if (!current) return
        try {
            if (action === "close") current.close()
            else current.detach()
        } catch {
            // Ignore teardown error
        }
    }

    public send(data: Uint8Array | string): void {
        if (!this.connection) return
        const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data
        this.connection.send(bytes)
    }

    public send_key(payload: string, app_cursor_payload?: string): void {
        const use_app_cursor = Boolean(this.terminal?.modes.applicationCursorKeysMode)
        this.send(use_app_cursor && app_cursor_payload ? app_cursor_payload : payload)
    }

    public send_key_event(event: TerminalKeyEventLike, has_selection: boolean, include_printable = true): boolean {
        const payload = map_keyboard_event_to_pty(
            event,
            Boolean(this.terminal?.modes.applicationCursorKeysMode),
            has_selection,
            include_printable
        )
        if (payload === null) return false
        this.send(payload)
        return true
    }

    public send_paste(text: string): void {
        this.send(format_paste_payload(text, Boolean(this.terminal?.modes.bracketedPasteMode)))
    }

    public is_mouse_wheel_capture_active(): boolean {
        const term = this.terminal
        if (!term) return false
        return term.buffer.active.type === "alternate" && term.modes.mouseTrackingMode !== "none"
    }

    public send_wheel(direction: "up" | "down"): boolean {
        const term = this.terminal
        if (!term || !this.is_mouse_wheel_capture_active()) return false
        const col = Math.max(1, Math.ceil(term.cols / 2))
        const row = Math.max(1, Math.ceil(term.rows / 2))
        this.send(format_sgr_wheel_sequence(direction, col, row))
        return true
    }

    public is_synchronized_output_active(): boolean {
        return Boolean(this.terminal?.modes.synchronizedOutputMode)
    }

    public get_snapshot(is_dark: boolean): TerminalBufferSnapshot {
        const term = this.ensure_terminal()
        return this.snapshot_cache.extract(term, {
            theme: is_dark ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME,
            is_dark,
            unwrap_lines: term.buffer.active.type === "normal",
            show_cursor: this.cursor_visible
        })
    }

    public get_plain_text(): string {
        return extract_buffer_plain_text(this.ensure_terminal())
    }

    public clear(): void {
        this.ensure_terminal().clear()
        this.snapshot_cache.invalidate()
        this.dispatchEvent(new Event("reset"))
    }

    public resize(cols: number, rows: number): void {
        if (cols <= 0 || rows <= 0) return
        const term = this.ensure_terminal()
        if (term.cols !== cols || term.rows !== rows) {
            try {
                term.resize(cols, rows)
            } catch {
                // Ignore resize race
            }
            return
        }
        if (this.state.cols !== cols || this.state.rows !== rows) {
            this.update_state({ cols, rows })
            this.connection?.resize(cols, rows)
        }
    }

    public disconnect(): void {
        this.teardown_connection("close")
        this.update_state({
            status: "disconnected",
            session_id: null
        })
        void this.refresh_sessions()
    }

    public handle_visibility_resume(): void {
        this.connection?.resume()
    }
}

export const pty_controller = new PtyController()

if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            pty_controller.handle_visibility_resume()
        }
    })
}

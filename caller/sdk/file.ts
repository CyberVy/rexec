import {
    CreditWindow,
    TRANSFER_MAX_CHUNK_BYTES,
    TRANSFER_WINDOW_BYTES,
    transfer_refill_threshold,
    type FileSink,
    type FileSource,
    type PullOptions,
    type PullResult,
    type PushOptions,
    type PushResult
} from "@core/file"
import {
    HUB_ROUTES,
    type FilePullEndMessage,
    type FilePullMetaMessage,
    type FilePullStartMessage,
    type FilePushEndMessage,
    type FilePushStartMessage,
    type TransferCreditMessage,
    type TransferErrorMessage
} from "@core/protocol"
import {
    TRANSFER_ID_BYTES,
    WsClient,
    build_ws_url,
    decode_transfer_frame,
    encode_transfer_frame
} from "@core/transport"

const WS_PING_INTERVAL_MS = 20_000
const WS_IDLE_TIMEOUT_MS = WS_PING_INTERVAL_MS * 3
const WS_CONNECT_TIMEOUT_MS = 10_000
const WS_SEND_HIGH_WATER_BYTES = 512 * 1024

type HubToCallerFileMessage =
    | FilePullMetaMessage
    | FilePullEndMessage
    | FilePushEndMessage
    | TransferCreditMessage
    | TransferErrorMessage

function generate_transfer_id(): string {
    return crypto.randomUUID().replace(/-/g, "").slice(0, TRANSFER_ID_BYTES)
}

function make_abort_error(signal?: AbortSignal): Error {
    return signal?.reason instanceof Error ? signal.reason : new Error("Transfer aborted")
}

/**
 * Pulls a remote file or directory from the Hub over `/ws/file` and writes
 * chunks into `sink` with end-to-end credit backpressure.
 */
export async function pull_file(
    hub_url: string,
    token: string,
    remote_path: string,
    sink: FileSink,
    options?: PullOptions
): Promise<PullResult> {
    if (options?.signal?.aborted) {
        sink.cleanup?.()
        throw make_abort_error(options.signal)
    }

    const transfer_id = generate_transfer_id()
    const writer = sink.stream.getWriter()
    const refill_threshold = transfer_refill_threshold(TRANSFER_WINDOW_BYTES)
    const start_time = Date.now()

    let settled = false
    let ended = false
    let is_directory = Boolean(options?.recursive)
    let total_size = 0
    let transferred = 0
    let pending_credit_bytes = 0
    let write_queue = Promise.resolve()

    let resolve_done!: (result: PullResult) => void
    let reject_done!: (err: Error) => void
    const done_promise = new Promise<PullResult>((resolve, reject) => {
        resolve_done = resolve
        reject_done = reject
    })
    done_promise.catch(() => {})

    const on_abort = () => {
        fail_pull(make_abort_error(options?.signal), true)
    }

    const fail_pull = (err: Error, notify_remote: boolean): void => {
        if (settled) return
        settled = true
        options?.signal?.removeEventListener("abort", on_abort)
        if (notify_remote && ws.is_open) {
            ws.send_json({
                type: "transfer:error",
                transfer_id,
                error: err.message
            } satisfies TransferErrorMessage)
        }
        ws.close(1000, "Pull failed")
        writer.abort(err).catch(() => {})
        sink.cleanup?.()
        reject_done(err)
    }

    const finish_ok = (result: PullResult): void => {
        if (settled) return
        settled = true
        options?.signal?.removeEventListener("abort", on_abort)
        ws.close(1000, "Pull completed")
        resolve_done(result)
    }

    const ws = new WsClient({
        url: build_ws_url(hub_url, HUB_ROUTES.WS_FILE.path, token),
        reconnect: false,
        ping_interval_ms: WS_PING_INTERVAL_MS,
        idle_timeout_ms: WS_IDLE_TIMEOUT_MS,
        connect_timeout_ms: WS_CONNECT_TIMEOUT_MS,
        on_message: (raw) => {
            if (settled) return
            let msg: HubToCallerFileMessage
            try {
                msg = JSON.parse(raw) as HubToCallerFileMessage
            } catch {
                return
            }
            if (msg.transfer_id !== transfer_id) return

            if (msg.type === "file:pull_meta") {
                is_directory = Boolean(msg.meta.is_directory || options?.recursive)
                total_size = msg.meta.is_directory ? 0 : msg.meta.size
                return
            }

            if (msg.type === "file:pull_end") {
                ended = true
                const sha256 = msg.sha256
                write_queue = write_queue.then(async () => {
                    if (settled) return
                    try {
                        try {
                            await writer.close()
                        } catch (err) {
                            if (!(err instanceof Error && err.message.includes("WritableStream is closed"))) {
                                throw err
                            }
                        }
                        await sink.wait_for_finish()
                        finish_ok({ transferred, is_directory, sha256 })
                    } catch (err) {
                        fail_pull(err instanceof Error ? err : new Error(String(err)), false)
                    }
                })
                return
            }

            if (msg.type === "transfer:error") {
                fail_pull(new Error(msg.error || "Transfer failed"), false)
            }
        },
        on_binary: (bytes) => {
            if (settled || ended) return
            const decoded = decode_transfer_frame(bytes)
            if (!decoded || decoded.transfer_id !== transfer_id) return

            const payload = decoded.payload
            const payload_bytes = payload.byteLength

            write_queue = write_queue.then(async () => {
                if (settled) return
                try {
                    transferred += payload_bytes
                    const elapsed_s = (Date.now() - start_time) / 1000
                    const speed = elapsed_s > 0 ? transferred / elapsed_s : 0
                    options?.on_progress?.({ transferred, total: total_size, speed }, payload)
                    await writer.write(payload)
                } catch (err) {
                    fail_pull(err instanceof Error ? err : new Error(String(err)), true)
                    return
                }
                if (settled || ended) return
                pending_credit_bytes += payload_bytes
                if (pending_credit_bytes >= refill_threshold) {
                    const credit_bytes = pending_credit_bytes
                    pending_credit_bytes = 0
                    ws.send_json({
                        type: "transfer:credit",
                        transfer_id,
                        bytes: credit_bytes
                    } satisfies TransferCreditMessage)
                }
            })
        },
        on_close: (event) => {
            if (!settled && !ended) {
                fail_pull(new Error(event.reason || "File transfer connection closed"), false)
            }
        },
        on_dead: (reason) => {
            if (!settled && !ended) {
                fail_pull(new Error(reason || "File transfer connection lost"), false)
            }
        }
    })

    options?.signal?.addEventListener("abort", on_abort, { once: true })

    try {
        await ws.connect()
        if (!settled) {
            ws.send_json({
                type: "file:pull_start",
                transfer_id,
                path: remote_path,
                recursive: Boolean(options?.recursive),
                window_bytes: TRANSFER_WINDOW_BYTES
            } satisfies FilePullStartMessage)
        }
        return await done_promise
    } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        fail_pull(error, false)
        throw error
    } finally {
        options?.signal?.removeEventListener("abort", on_abort)
        writer.releaseLock()
        ws.close(1000, "Pull finished")
    }
}

/**
 * Streams a `FileSource` to the Hub over `/ws/file` with end-to-end credit
 * backpressure and bounded WebSocket send buffering.
 */
export async function push_file(
    hub_url: string,
    token: string,
    source: FileSource,
    remote_path: string,
    options?: PushOptions
): Promise<PushResult> {
    if (options?.signal?.aborted) {
        source.cleanup?.()
        throw make_abort_error(options.signal)
    }

    const transfer_id = generate_transfer_id()
    const credit = new CreditWindow(TRANSFER_WINDOW_BYTES)
    const drain_abort = new AbortController()
    const reader = source.stream.getReader()
    const start_time = Date.now()

    let settled = false
    let remote_notified = false
    let failure: Error | null = null
    let transferred = 0

    let resolve_done!: (result: { sha256?: string }) => void
    let reject_done!: (err: Error) => void
    const done_promise = new Promise<{ sha256?: string }>((resolve, reject) => {
        resolve_done = resolve
        reject_done = reject
    })
    done_promise.catch(() => {})

    const fail_push = (err: Error, notified: boolean): void => {
        if (settled) return
        settled = true
        failure = err
        remote_notified = notified
        drain_abort.abort()
        credit.fail(err)
        reader.cancel(err).catch(() => {})
        reject_done(err)
    }

    const on_abort = () => {
        const err = make_abort_error(options?.signal)
        if (ws.is_open) {
            ws.send_json({
                type: "transfer:error",
                transfer_id,
                error: err.message
            } satisfies TransferErrorMessage)
        }
        fail_push(err, true)
    }

    const ws = new WsClient({
        url: build_ws_url(hub_url, HUB_ROUTES.WS_FILE.path, token),
        reconnect: false,
        ping_interval_ms: WS_PING_INTERVAL_MS,
        idle_timeout_ms: WS_IDLE_TIMEOUT_MS,
        connect_timeout_ms: WS_CONNECT_TIMEOUT_MS,
        on_message: (raw) => {
            if (settled) return
            let msg: HubToCallerFileMessage
            try {
                msg = JSON.parse(raw) as HubToCallerFileMessage
            } catch {
                return
            }
            if (msg.transfer_id !== transfer_id) return

            if (msg.type === "transfer:credit") {
                credit.grant(msg.bytes)
                return
            }

            if (msg.type === "file:push_end") {
                settled = true
                resolve_done({ sha256: msg.sha256 })
                return
            }

            if (msg.type === "transfer:error") {
                fail_push(new Error(msg.error || "Transfer failed"), true)
            }
        },
        on_close: (event) => {
            if (!settled) {
                fail_push(new Error(event.reason || "File transfer connection closed"), true)
            }
        },
        on_dead: (reason) => {
            if (!settled) {
                fail_push(new Error(reason || "File transfer connection lost"), true)
            }
        }
    })

    options?.signal?.addEventListener("abort", on_abort, { once: true })

    try {
        await ws.connect()
        if (failure) throw failure

        ws.send_json({
            type: "file:push_start",
            transfer_id,
            path: remote_path,
            size: source.size,
            mode: source.mode,
            recursive: source.is_directory,
            window_bytes: TRANSFER_WINDOW_BYTES
        } satisfies FilePushStartMessage)

        while (true) {
            const { done, value: chunk } = await reader.read()
            if (failure) throw failure
            if (done) break
            if (chunk.byteLength === 0) continue

            let offset = 0
            while (offset < chunk.byteLength) {
                const remaining = chunk.byteLength - offset
                const allowed = await credit.take(Math.min(remaining, TRANSFER_MAX_CHUNK_BYTES))
                if (failure) throw failure

                const can_send = await ws.wait_for_drain(WS_SEND_HIGH_WATER_BYTES, drain_abort.signal)
                if (!can_send) {
                    throw failure ?? new Error("File transfer connection closed during push")
                }

                const slice =
                    offset === 0 && allowed === chunk.byteLength ? chunk : chunk.subarray(offset, offset + allowed)
                ws.send_binary(encode_transfer_frame(transfer_id, slice))
                transferred += slice.byteLength
                const elapsed_s = (Date.now() - start_time) / 1000
                const speed = elapsed_s > 0 ? transferred / elapsed_s : 0
                options?.on_progress?.({ transferred, total: source.size, speed }, slice)
                offset += allowed
            }
        }

        if (failure) throw failure
        ws.send_json({
            type: "file:push_end",
            transfer_id
        } satisfies FilePushEndMessage)

        const result = await done_promise
        return {
            transferred,
            is_directory: source.is_directory,
            sha256: result.sha256
        }
    } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        if (!remote_notified && ws.is_open) {
            ws.send_json({
                type: "transfer:error",
                transfer_id,
                error: error.message
            } satisfies TransferErrorMessage)
        }
        fail_push(error, true)
        source.cleanup?.()
        throw error
    } finally {
        options?.signal?.removeEventListener("abort", on_abort)
        drain_abort.abort()
        reader.releaseLock()
        ws.close(1000, "Push finished")
    }
}

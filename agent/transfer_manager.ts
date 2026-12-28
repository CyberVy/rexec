import crypto from "node:crypto"
import path from "node:path"
import {
    CreditWindow,
    TRANSFER_MAX_CHUNK_BYTES,
    TRANSFER_WINDOW_BYTES,
    transfer_refill_threshold,
    type FileSink,
    type FileSource
} from "@core/file"
import { create_node_sink, create_node_source } from "@adapters/nodejs"
import type {
    AgentToHubMessage,
    FilePullStartMessage,
    FilePushStartMessage,
    TransferCreditMessage,
    TransferErrorMessage
} from "@core/protocol"
import { decode_transfer_frame, encode_transfer_frame } from "@core/transport"

/** Cap outbound WebSocket send buffer so link pings never starve behind bulk file chunks. */
const WS_SEND_HIGH_WATER_BYTES = 512 * 1024

interface ActivePull {
    source: FileSource
    credit: CreditWindow
    abort_controller: AbortController
    aborted: boolean
}

interface ActivePush {
    sink: FileSink
    writer: WritableStreamDefaultWriter<Uint8Array>
    hash: crypto.Hash
    write_queue: Promise<void>
    send: (msg: AgentToHubMessage) => void
    pending_credit_bytes: number
    refill_threshold: number
    aborted: boolean
}

export class TransferManager {
    private active_pulls: Map<string, ActivePull> = new Map()
    private active_pushes: Map<string, ActivePush> = new Map()

    public handle_pull_start(
        msg: FilePullStartMessage,
        workspace: string,
        send: (msg: AgentToHubMessage) => void,
        send_binary: (packet: Uint8Array) => void,
        wait_for_drain: (max_buffered_bytes: number, signal?: AbortSignal) => Promise<boolean>
    ): void {
        const target_path = path.isAbsolute(msg.path) ? path.resolve(msg.path) : path.resolve(workspace, msg.path)

        console.log(`[rexec-agent] [pull:${msg.transfer_id.slice(0, 8)}] Preparing to send: ${target_path}`)

        let source: FileSource
        try {
            source = create_node_source(target_path, Boolean(msg.recursive))
        } catch (err) {
            send({
                type: "transfer:error",
                transfer_id: msg.transfer_id,
                error: (err as Error).message
            })
            return
        }

        send({
            type: "file:pull_meta",
            transfer_id: msg.transfer_id,
            meta: {
                path: target_path,
                size: source.size,
                is_directory: source.is_directory,
                mtime: source.mtime,
                mode: source.mode
            }
        })

        const window_bytes = msg.window_bytes && msg.window_bytes > 0 ? msg.window_bytes : TRANSFER_WINDOW_BYTES
        const pull: ActivePull = {
            source,
            credit: new CreditWindow(window_bytes),
            abort_controller: new AbortController(),
            aborted: false
        }
        this.active_pulls.set(msg.transfer_id, pull)

        const hash = crypto.createHash("sha256")
        const reader = source.stream.getReader()

        void (async () => {
            let completed = false
            try {
                while (true) {
                    const { done, value: chunk } = await reader.read()
                    if (done) break
                    if (pull.aborted) return
                    if (chunk.byteLength === 0) continue

                    let offset = 0
                    while (offset < chunk.byteLength) {
                        const remaining = chunk.byteLength - offset
                        const allowed = await pull.credit.take(Math.min(remaining, TRANSFER_MAX_CHUNK_BYTES))
                        if (pull.aborted) return

                        const can_send = await wait_for_drain(WS_SEND_HIGH_WATER_BYTES, pull.abort_controller.signal)
                        if (!can_send || pull.aborted) return

                        const slice =
                            offset === 0 && allowed === chunk.byteLength
                                ? chunk
                                : chunk.subarray(offset, offset + allowed)
                        hash.update(slice)
                        send_binary(encode_transfer_frame(msg.transfer_id, slice))
                        offset += allowed
                    }
                }

                if (pull.aborted) return
                completed = true
                const sha256 = hash.digest("hex")
                console.log(
                    `[rexec-agent] [pull:${msg.transfer_id.slice(0, 8)}] Completed (${source.size || "stream"} bytes, sha256: ${sha256.slice(0, 8)})`
                )
                send({
                    type: "file:pull_end",
                    transfer_id: msg.transfer_id,
                    sha256
                })
            } catch (err) {
                if (pull.aborted) return
                console.error(`[rexec-agent] [pull:${msg.transfer_id.slice(0, 8)}] Stream error:`, err)
                send({
                    type: "transfer:error",
                    transfer_id: msg.transfer_id,
                    error: `Transfer failed: ${(err as Error).message}`
                })
            } finally {
                if (!completed) {
                    reader.cancel().catch(() => {})
                    source.cleanup?.()
                }
                reader.releaseLock()
                this.active_pulls.delete(msg.transfer_id)
            }
        })()
    }

    public handle_transfer_credit(msg: TransferCreditMessage): void {
        const pull = this.active_pulls.get(msg.transfer_id)
        if (pull && !pull.aborted) {
            pull.credit.grant(msg.bytes)
        }
    }

    public handle_push_start(
        msg: FilePushStartMessage,
        workspace: string,
        send: (msg: AgentToHubMessage) => void
    ): void {
        const target_path = path.isAbsolute(msg.path) ? path.resolve(msg.path) : path.resolve(workspace, msg.path)

        console.log(
            `[rexec-agent] [push:${msg.transfer_id.slice(0, 8)}] Preparing to receive: ${target_path} (${msg.recursive ? "directory" : `${msg.size} bytes`})`
        )

        try {
            const sink = create_node_sink(target_path, Boolean(msg.recursive))
            const writer = sink.stream.getWriter()
            const hash = crypto.createHash("sha256")
            const window_bytes = msg.window_bytes && msg.window_bytes > 0 ? msg.window_bytes : TRANSFER_WINDOW_BYTES
            this.active_pushes.set(msg.transfer_id, {
                sink,
                writer,
                hash,
                write_queue: Promise.resolve(),
                send,
                pending_credit_bytes: 0,
                refill_threshold: transfer_refill_threshold(window_bytes),
                aborted: false
            })
        } catch (err) {
            send({
                type: "transfer:error",
                transfer_id: msg.transfer_id,
                error: `Failed to initialize destination: ${(err as Error).message}`
            })
        }
    }

    public handle_binary_data(data: Uint8Array): void {
        const decoded = decode_transfer_frame(data)
        if (!decoded) return

        const transfer_id = decoded.transfer_id
        const push = this.active_pushes.get(transfer_id)
        if (!push || push.aborted) return

        const payload = decoded.payload
        const payload_bytes = payload.byteLength

        push.write_queue = push.write_queue.then(async () => {
            if (push.aborted) return
            try {
                push.hash.update(payload)
                await push.writer.write(payload)
            } catch (err) {
                this.fail_push(transfer_id, err instanceof Error ? err : new Error(String(err)), true)
                return
            }
            if (push.aborted) return
            push.pending_credit_bytes += payload_bytes
            if (push.pending_credit_bytes >= push.refill_threshold) {
                const credit_bytes = push.pending_credit_bytes
                push.pending_credit_bytes = 0
                push.send({
                    type: "transfer:credit",
                    transfer_id,
                    bytes: credit_bytes
                })
            }
        })
    }

    public async handle_push_end(transfer_id: string, send: (msg: AgentToHubMessage) => void): Promise<void> {
        const push = this.active_pushes.get(transfer_id)
        if (!push || push.aborted) return

        try {
            await push.write_queue
            if (push.aborted) return
            try {
                await push.writer.close()
            } catch (err) {
                if (!(err instanceof Error && err.message.includes("WritableStream is closed"))) {
                    throw err
                }
            }
            await push.sink.wait_for_finish()
            const sha256 = push.hash.digest("hex")
            console.log(`[rexec-agent] [push:${transfer_id.slice(0, 8)}] Completed (sha256: ${sha256.slice(0, 8)})`)
            this.active_pushes.delete(transfer_id)
            send({
                type: "file:push_end",
                transfer_id,
                sha256
            })
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err))
            console.error(`[rexec-agent] [push:${transfer_id.slice(0, 8)}] Finish error:`, error)
            this.fail_push(transfer_id, new Error(`Failed to finalize destination: ${error.message}`), true)
        }
    }

    public handle_transfer_error(msg: TransferErrorMessage): void {
        this.cancel_pull(msg.transfer_id, msg.error)
        this.fail_push(msg.transfer_id, new Error(msg.error), false)
    }

    public abort_all(reason = "Transfer aborted"): void {
        for (const transfer_id of this.active_pulls.keys()) {
            this.cancel_pull(transfer_id, reason)
        }
        for (const transfer_id of this.active_pushes.keys()) {
            this.fail_push(transfer_id, new Error(reason), false)
        }
    }

    private cancel_pull(transfer_id: string, reason: string): void {
        const pull = this.active_pulls.get(transfer_id)
        if (!pull || pull.aborted) return
        pull.aborted = true
        pull.abort_controller.abort()
        pull.credit.fail(new Error(reason))
        pull.source.cleanup?.()
        this.active_pulls.delete(transfer_id)
    }

    private fail_push(transfer_id: string, err: Error, notify_hub: boolean): void {
        const push = this.active_pushes.get(transfer_id)
        if (!push || push.aborted) return
        push.aborted = true
        this.active_pushes.delete(transfer_id)
        push.writer.abort(err).catch(() => {})
        push.sink.cleanup?.()
        if (notify_hub) {
            push.send({
                type: "transfer:error",
                transfer_id,
                error: err.message
            })
        }
    }
}

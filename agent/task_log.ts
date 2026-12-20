import fs from "node:fs"
import path from "node:path"
import type { StreamType } from "@core/protocol"

const STREAM_STDOUT = 1
const STREAM_STDERR = 2
const HEADER_BYTES = 5
const FOOTER_BYTES = 4
const FRAME_OVERHEAD = HEADER_BYTES + FOOTER_BYTES
const READ_BATCH_BYTES = 64 * 1024

export const DEFAULT_MAX_TASK_LOG_BYTES = 100 * 1024 * 1024

export interface TaskLogRecord {
    stream: StreamType
    data: string
    offset: number
}

export interface AppendResult {
    written: boolean
    start_offset: number
    end_offset: number
}

function decode_stream_byte(byte: number): StreamType | null {
    if (byte === STREAM_STDOUT) return "stdout"
    if (byte === STREAM_STDERR) return "stderr"
    return null
}

function count_newlines(text: string): number {
    let count = 0
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) count++
    }
    return count
}

function slice_tail_from_record(text: string, skip_newlines_from_end: number): string {
    let remaining = skip_newlines_from_end
    for (let i = text.length - 1; i >= 0; i--) {
        if (text.charCodeAt(i) === 10) {
            remaining--
            if (remaining === 0) {
                return text.slice(i + 1)
            }
        }
    }
    return text
}

/**
 * Binary framed log file preserving interleaved stdout/stderr order and O(tail) backward seeks.
 * Frame layout: [1B stream][4B len BE][UTF-8 payload][4B len BE].
 */
export class TaskLogFile {
    public readonly file_path: string
    private readonly max_bytes: number
    private write_fd: number | null = null
    private _bytes_written = 0
    private _truncated = false

    public constructor(log_dir: string, task_id: string, max_bytes = DEFAULT_MAX_TASK_LOG_BYTES) {
        fs.mkdirSync(log_dir, { recursive: true })
        this.file_path = path.join(log_dir, `${task_id}.log`)
        this.max_bytes = max_bytes
        this.write_fd = fs.openSync(this.file_path, "w")
    }

    public get bytes_written(): number {
        return this._bytes_written
    }

    public get truncated(): boolean {
        return this._truncated
    }

    public append(stream: StreamType, data: string): AppendResult {
        const start_offset = this._bytes_written
        if (data.length === 0 || this.write_fd === null) {
            return { written: false, start_offset, end_offset: start_offset }
        }

        const payload = Buffer.from(data, "utf8")
        const frame_size = FRAME_OVERHEAD + payload.length
        if (this._truncated || start_offset + frame_size > this.max_bytes) {
            this._truncated = true
            return { written: false, start_offset, end_offset: start_offset }
        }

        const frame = Buffer.allocUnsafe(frame_size)
        frame[0] = stream === "stdout" ? STREAM_STDOUT : STREAM_STDERR
        frame.writeUInt32BE(payload.length, 1)
        payload.copy(frame, HEADER_BYTES)
        frame.writeUInt32BE(payload.length, HEADER_BYTES + payload.length)

        fs.writeSync(this.write_fd, frame, 0, frame.length, start_offset)
        this._bytes_written = start_offset + frame_size
        return { written: true, start_offset, end_offset: this._bytes_written }
    }

    public close_writer(): void {
        if (this.write_fd === null) return
        const fd = this.write_fd
        this.write_fd = null
        try {
            fs.closeSync(fd)
        } catch {
            // Ignore double-close or already-removed file errors.
        }
    }

    public remove(): void {
        this.close_writer()
        try {
            fs.rmSync(this.file_path, { force: true })
        } catch {
            // Ignore cleanup errors.
        }
    }

    public async stream_from(
        start_offset: number,
        end_offset: number,
        on_record: (record: TaskLogRecord) => boolean
    ): Promise<number> {
        const bound = Math.min(end_offset, this._bytes_written)
        let cursor = Math.max(0, start_offset)
        if (cursor >= bound) return cursor

        const handle = await fs.promises.open(this.file_path, "r")
        try {
            let pending = Buffer.alloc(0)
            let pending_start = cursor

            while (cursor < bound) {
                const to_read = Math.min(READ_BATCH_BYTES, bound - cursor)
                const chunk = Buffer.allocUnsafe(to_read)
                const { bytesRead } = await handle.read(chunk, 0, to_read, cursor)
                if (bytesRead <= 0) break

                const slice = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead)
                pending = pending.length > 0 ? Buffer.concat([pending, slice]) : slice
                cursor += bytesRead

                let local_pos = 0
                while (local_pos + HEADER_BYTES <= pending.length) {
                    const stream = decode_stream_byte(pending[local_pos])
                    if (!stream) {
                        throw new Error(`Invalid task log offset ${pending_start + local_pos}`)
                    }
                    const payload_len = pending.readUInt32BE(local_pos + 1)
                    const frame_len = FRAME_OVERHEAD + payload_len
                    if (local_pos + frame_len > pending.length) break

                    const data = pending
                        .subarray(local_pos + HEADER_BYTES, local_pos + HEADER_BYTES + payload_len)
                        .toString("utf8")
                    const record_end = pending_start + local_pos + frame_len
                    local_pos += frame_len

                    if (!on_record({ stream, data, offset: record_end })) {
                        return record_end
                    }
                }

                if (local_pos > 0) {
                    pending = pending.subarray(local_pos)
                    pending_start += local_pos
                }
            }

            return pending_start
        } finally {
            await handle.close().catch(() => {})
        }
    }

    public async read_tail(tail_lines: number, end_offset: number): Promise<TaskLogRecord[]> {
        const bound = Math.min(end_offset, this._bytes_written)
        if (tail_lines <= 0 || bound === 0) return []

        const handle = await fs.promises.open(this.file_path, "r")
        try {
            const collected: TaskLogRecord[] = []
            const footer_buf = Buffer.allocUnsafe(FOOTER_BYTES)
            let pos = bound
            let newlines_found = 0
            let is_last_record = true

            while (pos >= FRAME_OVERHEAD) {
                const { bytesRead: footer_read } = await handle.read(footer_buf, 0, FOOTER_BYTES, pos - FOOTER_BYTES)
                if (footer_read !== FOOTER_BYTES) break

                const payload_len = footer_buf.readUInt32BE(0)
                const frame_len = FRAME_OVERHEAD + payload_len
                const frame_start = pos - frame_len
                if (frame_start < 0) break

                const frame_buf = Buffer.allocUnsafe(HEADER_BYTES + payload_len)
                const { bytesRead: frame_read } = await handle.read(frame_buf, 0, frame_buf.length, frame_start)
                if (frame_read !== frame_buf.length) break

                const stream = decode_stream_byte(frame_buf[0])
                if (!stream) break

                const data = frame_buf.subarray(HEADER_BYTES).toString("utf8")
                const search_text = is_last_record && data.endsWith("\n") ? data.slice(0, -1) : data
                is_last_record = false

                const record_newlines = count_newlines(search_text)
                if (newlines_found + record_newlines >= tail_lines) {
                    const needed = tail_lines - newlines_found
                    const trimmed =
                        search_text.length === data.length
                            ? slice_tail_from_record(data, needed)
                            : `${slice_tail_from_record(search_text, needed)}\n`
                    if (trimmed.length > 0) {
                        collected.push({ stream, data: trimmed, offset: pos })
                    }
                    break
                }

                newlines_found += record_newlines
                collected.push({ stream, data, offset: pos })
                pos = frame_start
            }

            collected.reverse()
            return collected
        } finally {
            await handle.close().catch(() => {})
        }
    }
}

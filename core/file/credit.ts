/** Maximum in-flight payload bytes allowed per transfer (bounded well below 128 MiB DO RAM). */
export const TRANSFER_WINDOW_BYTES = 2 * 1024 * 1024

/** Receiver replenishes credits in batches of this size (1/4 window) to keep pipelining full. */
export const TRANSFER_CREDIT_REFILL_BYTES = 512 * 1024

/** Maximum binary payload bytes per transfer WebSocket frame. */
export const TRANSFER_MAX_CHUNK_BYTES = 64 * 1024

/** Inactivity/stall timeout for file transfers (resets on chunk or credit progress). */
export const TRANSFER_IDLE_TIMEOUT_MS = 120_000

/** Computes a deadlock-free refill batch threshold for a given window size. */
export function transfer_refill_threshold(window_bytes: number): number {
    return Math.min(TRANSFER_CREDIT_REFILL_BYTES, Math.max(1, Math.floor(window_bytes / 2)))
}

/**
 * End-to-end byte credit window for backpressured streaming over WebSocket.
 * Enforces that total unacknowledged in-flight bytes never exceed the granted window.
 */
export class CreditWindow {
    private available: number
    private failure: Error | null = null
    private waiter: { resolve: () => void; reject: (err: Error) => void } | null = null

    public constructor(initial_bytes: number) {
        this.available = Math.max(0, initial_bytes)
    }

    /**
     * Waits until at least 1 byte of credit is available, then reserves up to `requested_bytes`.
     */
    public async take(requested_bytes: number): Promise<number> {
        if (this.failure) throw this.failure
        while (this.available <= 0) {
            await new Promise<void>((resolve, reject) => {
                this.waiter = { resolve, reject }
            })
            if (this.failure) throw this.failure
        }
        const granted = Math.min(requested_bytes, this.available)
        this.available -= granted
        return granted
    }

    /** Replenishes credit after the receiver drains bytes downstream. */
    public grant(bytes: number): void {
        if (this.failure || bytes <= 0) return
        this.available += bytes
        if (this.waiter && this.available > 0) {
            const waiter = this.waiter
            this.waiter = null
            waiter.resolve()
        }
    }

    /** Aborts any blocked or subsequent `take()` call. */
    public fail(err: Error): void {
        if (this.failure) return
        this.failure = err
        if (this.waiter) {
            const waiter = this.waiter
            this.waiter = null
            waiter.reject(err)
        }
    }
}

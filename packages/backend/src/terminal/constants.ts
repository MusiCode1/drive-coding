/** Second WS client while the first is still alive — retry after cleanup (≤10s). */
export const TERMINAL_WS_BUSY = 4409
/** Terminal session was ended explicitly (DELETE) — user must POST again. */
export const TERMINAL_WS_ENDED = 4410
/** Access JWT expired — reconnect after refresh. */
export const TERMINAL_WS_AUTH_EXPIRED = 4401

/** Two missed ping cycles × 5s interval = 10s liveness budget. */
export const TERMINAL_PING_INTERVAL_MS = 5_000
export const TERMINAL_LIVENESS_MS = 10_000

/**
 * Max unsent bytes before we pause PTY reads. Sized for ~10s at ~50KB/s on a slow
 * mobile link (Avigail delta finding 1).
 */
export const TERMINAL_OUTPUT_BACKPRESSURE_BYTES = 512_000

/** Second WS client while the first is still alive — retry after cleanup (≤10s). */
export const TERMINAL_WS_BUSY = 4409
/** Terminal session was ended explicitly (DELETE) — user must POST again. */
export const TERMINAL_WS_ENDED = 4410
/** Access JWT expired — reconnect after refresh. */
export const TERMINAL_WS_AUTH_EXPIRED = 4401

/** Two missed ping cycles × 5s interval = 10s liveness budget. */
export const TERMINAL_PING_INTERVAL_MS = 5_000
export const TERMINAL_LIVENESS_MS = 10_000

export const TERMINAL_OUTPUT_WINDOW_BYTES = 512_000
export const TERMINAL_MAX_QUEUED_BYTES = 512_000
export const TERMINAL_MAX_CONTROL_BYTES = 128 * 1024

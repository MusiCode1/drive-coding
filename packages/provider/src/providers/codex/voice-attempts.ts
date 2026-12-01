import { createLogger } from "@drive-coding/core/log"
import { parseExtParams } from "../../extensions/types.js"

const START = "_drive/voice/start"
const STOP = "_drive/voice/stop"
const LEASE = "_drive/voice/lease"
const RESERVATION_MS = 15_000
// Leave room for Chromium's throttled timers while the phone is locked.
const ACTIVE_LEASE_MS = 90_000
const PENDING_STOP_MS = 8_000
const STOP_ACK_TIMEOUT_MS = 7_000
const STOP_RETRY_MS = 5_000
const MAX_PENDING_STOPS = 3
const log = createLogger("provider.codex.voice")

export type VoiceRpcReply =
  | { result: unknown }
  | { error: { code: number; message: string; data?: unknown } }

type Invoke = (
  method: typeof START | typeof STOP,
  params: Record<string, unknown>,
) => Promise<VoiceRpcReply>

type Attempt = {
  id?: string
  start?: "pending" | "settled"
  closing?: Closing
  timer?: ReturnType<typeof setTimeout>
}

type Closing = {
  reply: Promise<VoiceRpcReply>
  complete: (reply: VoiceRpcReply) => void
  deadline?: ReturnType<typeof setTimeout>
  pendingStops: number
  earlyStops: number
  finalStops: number
  retryAt: number
  confirmed: boolean
}

const success = { result: {} }
const failed = (message: string, code = -32000): VoiceRpcReply => ({ error: { code, message } })
const disconnected = failed("Voice provider disconnected")

function completeClose(closing: Closing, reply: VoiceRpcReply) {
  clearTimeout(closing.deadline)
  closing.complete(reply)
}

/** One owner per thread on this provider connection, which can outlive an HTTP client or backend. */
export function createVoiceAttempts(invoke: Invoke) {
  const attempts = new Map<string, Attempt>()
  let disposed = false

  function schedule(attempt: Attempt, callback: () => void, ms: number) {
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(callback, ms)
    attempt.timer.unref()
  }

  function sendStop(sessionId: string, attempt: Attempt, closing: Closing) {
    if (disposed || closing.confirmed || closing.pendingStops >= MAX_PENDING_STOPS) return
    const afterStart = attempt.start !== "pending"
    // Leave one slot for a definitive Stop even if all safeguards are still unanswered.
    if (!afterStart && closing.earlyStops >= MAX_PENDING_STOPS - 1) return
    const delay = closing.retryAt - Date.now()
    if (delay > 0) {
      schedule(attempt, () => sendStop(sessionId, attempt, closing), delay)
      return
    }
    const stopNumber = afterStart ? ++closing.finalStops : ++closing.earlyStops
    closing.pendingStops++
    closing.retryAt = Date.now() + STOP_ACK_TIMEOUT_MS + STOP_RETRY_MS
    schedule(
      attempt,
      () => sendStop(sessionId, attempt, closing),
      STOP_ACK_TIMEOUT_MS + STOP_RETRY_MS,
    )
    void requestStop(sessionId, attempt, closing, afterStart, stopNumber)
  }

  async function requestStop(
    sessionId: string,
    attempt: Attempt,
    closing: Closing,
    afterStart: boolean,
    stopNumber: number,
  ) {
    const reply = await invoke(STOP, { sessionId }).catch(() =>
      failed("Voice Stop could not be sent"),
    )
    if (disposed) return
    closing.pendingStops--
    const unknownSession = `Unknown session: ${sessionId}`
    const absent =
      "error" in reply &&
      reply.error.code === -32602 &&
      (reply.error.message === unknownSession ||
        reply.error.message === `Invalid params: ${unknownSession}`)
    if (afterStart && ("result" in reply || absent)) {
      closing.confirmed = true
      clearTimeout(attempt.timer)
      completeClose(closing, absent && !attempt.id ? reply : success)
    } else if (afterStart && stopNumber === 1) {
      completeClose(closing, reply)
    }
    // A definitive ACK confirms closure. Older thread-wide Stops can still affect a new Start.
    if (closing.confirmed) {
      if (closing.pendingStops === 0) attempts.delete(sessionId)
      return
    }
    const mostRecent = stopNumber === (afterStart ? closing.finalStops : closing.earlyStops)
    if (mostRecent && afterStart === (attempt.start !== "pending")) {
      closing.retryAt = Math.min(closing.retryAt, Date.now() + STOP_RETRY_MS)
    }
    sendStop(sessionId, attempt, closing)
  }

  function close(sessionId: string, attempt: Attempt): Promise<VoiceRpcReply> {
    if (attempt.closing) {
      return attempt.closing.confirmed ? Promise.resolve(success) : attempt.closing.reply
    }
    clearTimeout(attempt.timer)
    if (!attempt.start && attempt.id) {
      attempts.delete(sessionId)
      return Promise.resolve(success)
    }
    let complete!: Closing["complete"]
    const reply = new Promise<VoiceRpcReply>((resolve) => {
      complete = resolve
    })
    const closing: Closing = {
      reply,
      complete,
      pendingStops: 0,
      earlyStops: 0,
      finalStops: 0,
      retryAt: 0,
      confirmed: false,
    }
    attempt.closing = closing
    const waitingForStart = attempt.start === "pending"
    // The local deadline only answers the caller. The thread stays owned until the pending
    // Start and all issued Stops settle and a Stop ordered after Start confirms closure.
    closing.deadline = setTimeout(
      () => {
        const startPending = attempt.start === "pending"
        const message = startPending
          ? "Voice Start and Stop are still unconfirmed"
          : "Voice Stop acknowledgement timed out"
        log.warn({ startPending, pendingStops: closing.pendingStops }, message)
        completeClose(closing, failed(message))
      },
      STOP_ACK_TIMEOUT_MS + (waitingForStart ? PENDING_STOP_MS : 0),
    )
    closing.deadline.unref()
    if (waitingForStart) {
      schedule(attempt, () => sendStop(sessionId, attempt, closing), PENDING_STOP_MS)
    } else {
      sendStop(sessionId, attempt, closing)
    }
    return reply
  }

  function expiry(sessionId: string, attempt: Attempt, ms: number): VoiceRpcReply {
    schedule(attempt, () => void close(sessionId, attempt), ms)
    return { result: { expiresInMs: ms } }
  }

  async function handle(method: string, raw: unknown): Promise<VoiceRpcReply> {
    if (disposed) return disconnected
    try {
      if (method === LEASE) {
        const { sessionId, attemptId, action } = parseExtParams(LEASE, raw)
        const current = attempts.get(sessionId)
        if (action === "reserve") {
          if (current) return failed("Another voice call is active or still closing")
          const reserved: Attempt = { id: attemptId }
          attempts.set(sessionId, reserved)
          return expiry(sessionId, reserved, RESERVATION_MS)
        }
        if (!current?.start || current.closing || current.id !== attemptId) {
          return failed("Voice attempt has ended")
        }
        return expiry(sessionId, current, ACTIVE_LEASE_MS)
      }
      if (method === START) {
        const { sessionId, attemptId, ...voice } = parseExtParams(START, raw)
        const current = attempts.get(sessionId)
        if (attemptId && current?.id !== attemptId) return failed("Voice reservation has ended")
        if (current && (current.start || current.closing || !attemptId)) {
          return failed("Another voice call is active or still closing")
        }
        const attempt = current ?? {}
        attempts.set(sessionId, attempt)
        attempt.start = "pending"
        if (attemptId) expiry(sessionId, attempt, ACTIVE_LEASE_MS)
        const answer = await invoke(START, { sessionId, ...voice }).catch(() =>
          failed("Voice Start could not be sent"),
        )
        if (disposed) return disconnected
        attempt.start = "settled"
        if (attempt.closing) {
          clearTimeout(attempt.timer)
          attempt.closing.retryAt = 0
          sendStop(sessionId, attempt, attempt.closing)
          return failed("Voice attempt has ended")
        }
        if ("error" in answer) void close(sessionId, attempt)
        return answer
      }
      const { sessionId, attemptId } = parseExtParams(STOP, raw)
      const current = attempts.get(sessionId)
      if (current) {
        if (current.id !== attemptId) return success
        return close(sessionId, current)
      }
      if (attemptId) return success
      // Older clients can still Stop an unmanaged provider call. Hold the thread until
      // the provider confirms closure and all pending requests have settled.
      const stopping: Attempt = {}
      attempts.set(sessionId, stopping)
      return close(sessionId, stopping)
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error), -32602)
    }
  }

  return {
    handles: (method: unknown) => method === START || method === STOP || method === LEASE,
    handle,
    dispose() {
      disposed = true
      for (const attempt of attempts.values()) {
        clearTimeout(attempt.timer)
        if (attempt.closing) completeClose(attempt.closing, disconnected)
      }
      attempts.clear()
    },
  }
}

import { parseExtParams } from "../../extensions/types.js"

const START = "_drive/voice/start"
const STOP = "_drive/voice/stop"
const LEASE = "_drive/voice/lease"
const RESERVATION_MS = 15_000
// Leave room for Chromium's throttled timers while the phone is locked.
const ACTIVE_LEASE_MS = 90_000
const PENDING_STOP_MS = 45_000
const STOP_RETRY_MS = 5_000

export type VoiceRpcReply =
  | { result: unknown }
  | { error: { code: number; message: string; data?: unknown } }

type Invoke = (
  method: typeof START | typeof STOP,
  params: Record<string, unknown>,
) => Promise<VoiceRpcReply>
type Attempt = {
  id?: string
  start?: Promise<VoiceRpcReply>
  close?: Promise<VoiceRpcReply>
  timer?: ReturnType<typeof setTimeout>
}

const success = { result: {} }
const failed = (message: string, code = -32000): VoiceRpcReply => ({ error: { code, message } })

/** One owner per thread on this provider connection, which can outlive an HTTP client or backend. */
export function createVoiceAttempts(invoke: Invoke) {
  const attempts = new Map<string, Attempt>()
  let disposed = false

  function schedule(attempt: Attempt, callback: () => void, ms: number) {
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(callback, ms)
    attempt.timer.unref()
  }

  async function finish(sessionId: string, attempt: Attempt): Promise<VoiceRpcReply> {
    if (disposed) return failed("Voice provider disconnected")
    const reply = await invoke(STOP, { sessionId })
    if (disposed) return reply
    // Unknown thread on this connection means there is no realtime call left to stop.
    const absent =
      "error" in reply &&
      reply.error.code === -32602 &&
      reply.error.message.startsWith("Unknown session:")
    if ("result" in reply || absent || !attempt.start) {
      attempts.delete(sessionId)
    } else {
      schedule(attempt, () => void finish(sessionId, attempt), STOP_RETRY_MS)
    }
    return absent && attempt.id ? success : reply
  }

  function close(sessionId: string, attempt: Attempt): Promise<VoiceRpcReply> {
    if (attempt.close) return attempt.close
    clearTimeout(attempt.timer)
    if (!attempt.start) {
      attempts.delete(sessionId)
      return Promise.resolve(success)
    }
    // The provider Stop addresses the whole thread. Keep the reservation until the pending
    // Start and the ensuing Stop have settled, even if the HTTP caller already timed out.
    let earlyStop: Promise<VoiceRpcReply> | undefined
    schedule(
      attempt,
      () => {
        earlyStop = invoke(STOP, { sessionId })
      },
      PENDING_STOP_MS,
    )
    attempt.close = attempt.start.then(async () => {
      clearTimeout(attempt.timer)
      await earlyStop
      return finish(sessionId, attempt)
    })
    return attempt.close
  }

  function expiry(sessionId: string, attempt: Attempt, ms: number): VoiceRpcReply {
    schedule(attempt, () => void close(sessionId, attempt), ms)
    return { result: { expiresInMs: ms } }
  }

  async function handle(method: string, raw: unknown): Promise<VoiceRpcReply> {
    if (disposed) return failed("Voice provider disconnected")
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
        if (!current?.start || current.close || current.id !== attemptId) {
          return failed("Voice attempt has ended")
        }
        return expiry(sessionId, current, ACTIVE_LEASE_MS)
      }
      if (method === START) {
        const { sessionId, attemptId, ...voice } = parseExtParams(START, raw)
        const current = attempts.get(sessionId)
        if (attemptId && current?.id !== attemptId) return failed("Voice reservation has ended")
        if (current && (current.start || current.close || !attemptId)) {
          return failed("Another voice call is active or still closing")
        }
        const attempt = current ?? {}
        attempts.set(sessionId, attempt)
        attempt.start = invoke(START, { sessionId, ...voice })
        if (attemptId) expiry(sessionId, attempt, ACTIVE_LEASE_MS)
        const answer = await attempt.start
        if (attempt.close) return failed("Voice attempt has ended")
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
      // that provider request settles so it cannot race with a new managed Start.
      const stopping: Attempt = {}
      attempts.set(sessionId, stopping)
      stopping.close = finish(sessionId, stopping)
      return stopping.close
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error), -32602)
    }
  }

  return {
    handles: (method: unknown) => method === START || method === STOP || method === LEASE,
    handle,
    dispose() {
      disposed = true
      for (const attempt of attempts.values()) clearTimeout(attempt.timer)
      attempts.clear()
    },
  }
}

import type { LiveCommand, LiveEvent, LiveSession } from "@drive-coding/core/voice/live-types"
import { liveInfo, liveWarn } from "../util/live-log"
import type { LiveConnector } from "./live-session"

export type ReconnectTrigger = "go_away" | "unexpected_close"
export type ReconnectStep = { delayMs: number; withHandle: boolean }
export type CloseInfo = { code?: number; reason?: string }
type ContextCommand = Extract<LiveCommand, { type: "context" }>
type Attempt = { gen: number; close?: CloseInfo; handle?: string; resumable?: boolean }
type SwapInfo = { resumed: boolean; trigger: ReconnectTrigger }

export function reconnectPlan(opts: { hasHandle: boolean }): readonly ReconnectStep[] {
  return opts.hasHandle
    ? [
        { delayMs: 0, withHandle: true },
        { delayMs: 1_000, withHandle: true },
        { delayMs: 3_000, withHandle: false },
      ]
    : [
        { delayMs: 0, withHandle: false },
        { delayMs: 2_000, withHandle: false },
      ]
}

export function isHandleRejected(close: CloseInfo | undefined): boolean {
  return close?.code === 1008 && /session not found/i.test(close.reason ?? "")
}

export function goAwayDeadlineMs(timeLeftMs: number | null): number {
  return Math.max(0, (timeLeftMs ?? 5_000) - 1_500)
}

export async function connectOnce(opts: {
  connector: LiveConnector
  resumeHandle?: string
  connectTimeoutMs: number
  onEvent: (event: LiveEvent) => void
  isCancelled: () => boolean
}): Promise<LiveSession> {
  if (opts.isCancelled()) throw new Error("Live connection cancelled")
  const { token, model, sessionConfig } = await (opts.resumeHandle
    ? opts.connector.fetchToken({ resumeHandle: opts.resumeHandle })
    : opts.connector.fetchToken())
  // F2: cancellation during mint must never create a socket.
  if (opts.isCancelled()) throw new Error("Live connection cancelled")
  liveInfo("token", { model, configKeys: Object.keys(sessionConfig).join(",") })
  const session = await opts.connector.provider.connect({
    credential: token,
    model,
    providerConfig: sessionConfig,
    connectTimeoutMs: opts.connectTimeoutMs,
    onEvent: opts.onEvent,
  })
  if (opts.isCancelled()) {
    closeLiveSession(session)
    throw new Error("Live connection cancelled")
  }
  return session
}

export function closeLiveSession(session: LiveSession): void {
  try {
    session.close()
  } catch {
    // The transport may already have closed.
  }
}

export class LiveReconnector {
  #switching = false
  #runId = 0
  #resumeHandle: string | null = null
  #resumable = false
  #deadline: ReturnType<typeof setTimeout> | undefined
  #queue: ContextCommand[] = []
  #attempt: Attempt | undefined
  #retryWait: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | undefined

  constructor(
    private readonly deps: {
      connector: LiveConnector
      connectTimeoutMs: number
      eventSinkFor: (gen: number) => (event: LiveEvent) => void
      nextGen: () => number
      detach: () => void
      onSwap: (session: LiveSession, info: SwapInfo) => void
      onLost: (lastClose: CloseInfo | undefined) => void
      sendNow: (cmd: LiveCommand) => void
      sleep?: (ms: number) => Promise<void>
      setTimeout?: typeof setTimeout
      clearTimeout?: typeof clearTimeout
    },
  ) {}

  get switching(): boolean {
    return this.#switching
  }

  noteResumption(handle: string | null, resumable: boolean): void {
    if (resumable && handle) this.#resumeHandle = handle
    this.#resumable = resumable && !!this.#resumeHandle
    if (this.#resumable && this.#deadline !== undefined) this.start("go_away")
  }

  onGoAway(timeLeftMs: number | null): void {
    if (this.#switching || this.#deadline !== undefined) return
    const delay = goAwayDeadlineMs(timeLeftMs)
    if (this.#resumable || delay === 0) {
      this.start("go_away")
      return
    }
    const schedule = this.deps.setTimeout ?? setTimeout
    this.#deadline = schedule(() => this.start("go_away"), delay)
  }

  start(trigger: ReconnectTrigger, close?: CloseInfo): void {
    if (this.#switching) return
    this.#clearDeadline()
    this.#switching = true
    const runId = ++this.#runId
    this.deps.detach()
    void this.#run(trigger, close, runId)
  }

  onAttemptEvent(gen: number, event: LiveEvent): void {
    const attempt = this.#attempt
    if (attempt?.gen !== gen) return
    // The pending connection can report handshake metadata before it owns ingress.
    if (event.type === "closed") {
      attempt.close = { code: event.code, reason: event.reason }
    } else if (event.type === "error") {
      attempt.close ??= { reason: event.message }
    } else if (event.type === "resumption" && !attempt.close) {
      if (event.resumable && event.handle) attempt.handle = event.handle
      attempt.resumable = event.resumable
    }
  }

  queueContext(cmd: ContextCommand): void {
    if (this.#queue.length === 20) {
      this.#queue.shift()
      liveWarn("reconnect-context-dropped")
    }
    this.#queue.push(cmd)
  }

  reset(): void {
    this.#runId++
    this.#switching = false
    this.#resumeHandle = null
    this.#resumable = false
    this.#attempt = undefined
    this.#queue = []
    this.#clearDeadline()
    if (this.#retryWait) {
      const clear = this.deps.clearTimeout ?? clearTimeout
      clear(this.#retryWait.timer)
      this.#retryWait.resolve()
      this.#retryWait = undefined
    }
  }

  cancel(): void {
    this.reset()
  }

  #clearDeadline(): void {
    if (this.#deadline === undefined) return
    const clear = this.deps.clearTimeout ?? clearTimeout
    clear(this.#deadline)
    this.#deadline = undefined
  }

  #sleep(delayMs: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(delayMs)
    const schedule = this.deps.setTimeout ?? setTimeout
    return new Promise((resolve) => {
      const timer = schedule(() => {
        this.#retryWait = undefined
        resolve()
      }, delayMs)
      this.#retryWait = { timer, resolve }
    })
  }

  async #run(
    trigger: ReconnectTrigger,
    lastClose: CloseInfo | undefined,
    runId: number,
  ): Promise<void> {
    // A temporarily busy connection can only supply a checkpoint from its last safe turn.
    const handle = this.#resumeHandle ?? undefined
    const isCancelled = () => this.#runId !== runId
    let skipHandle = false
    for (const { delayMs, withHandle } of reconnectPlan({ hasHandle: handle !== undefined })) {
      if (withHandle && skipHandle) continue
      if (delayMs > 0) await this.#sleep(delayMs)
      if (isCancelled()) return

      const gen = this.deps.nextGen()
      const attempt: Attempt = { gen }
      this.#attempt = attempt
      let session: LiveSession
      try {
        session = await connectOnce({
          connector: this.deps.connector,
          resumeHandle: withHandle ? handle : undefined,
          connectTimeoutMs: this.deps.connectTimeoutMs,
          onEvent: this.deps.eventSinkFor(gen),
          isCancelled,
        })
      } catch {
        if (isCancelled()) return
        lastClose = attempt.close ?? lastClose
        skipHandle = skipHandle || (withHandle && isHandleRejected(attempt.close))
        continue
      } finally {
        // Revoke the sink before backoff or an intentional close can emit more events.
        if (this.#attempt === attempt) this.#attempt = undefined
      }
      if (isCancelled() || attempt.close) {
        closeLiveSession(session)
        if (isCancelled()) return
        lastClose = attempt.close
        skipHandle = skipHandle || (withHandle && isHandleRejected(lastClose))
        continue
      }

      this.#switching = false
      if (!withHandle) {
        this.#resumeHandle = null
        this.#resumable = false
      }
      if (attempt.handle) this.#resumeHandle = attempt.handle
      if (attempt.resumable !== undefined)
        this.#resumable = attempt.resumable && !!this.#resumeHandle
      const queue = this.#queue
      this.#queue = []
      this.deps.onSwap(session, { resumed: withHandle, trigger })
      for (const cmd of queue) {
        if (isCancelled()) return
        this.deps.sendNow(cmd)
      }
      return
    }
    if (!isCancelled()) this.deps.onLost(lastClose)
  }
}

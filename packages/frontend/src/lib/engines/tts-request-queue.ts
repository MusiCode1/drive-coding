import { classifyTtsFailure, type TtsRequestFailure } from "./tts-request-failure"

const MAX_ACTIVE_REQUESTS = 2
const DEFAULT_COOLDOWN_MS = 10_000
const ATTEMPT_TIMEOUT_MS = 60_000
// Keep setTimeout within the platform's signed 32-bit delay.
const MAX_TIMER_MS = 2_147_483_647

type QueueProgress = "queued" | "rate-limited" | "quota-exhausted" | "authorization"

export type TtsPlaybackCycle = { readonly kind: "automatic" | "explicit" }

type Request = {
  cycle: TtsPlaybackCycle
  segmentId: string
  scope: string
  signal: AbortSignal
  run(attempt: AbortController, onAudio: () => void): Promise<void>
  onStatus?(progress: QueueProgress, until?: number): void
}

type Job = Request & {
  done: Promise<void>
  resolve(): void
  reject(error: unknown): void
  onAbort(): void
  attempt?: AbortController
  firstAudio: boolean
}

type Hold = {
  error: TtsRequestFailure
  until: number
  probe?: Job
  closed: boolean
  explicitOnly: boolean
}

export type PlaybackRequestWindow = {
  current?: string
  next?: string
  currentReady: boolean
  admit?(segmentId: string): void
}

export class TtsRequestQueue {
  readonly #jobs = new Map<string, Job>()
  readonly #active = new Set<Job>()
  readonly #holds = new Map<string, Hold>()
  readonly #failedCycles = new WeakMap<TtsPlaybackCycle, Map<string, Hold>>()
  #timer?: ReturnType<typeof setTimeout>

  constructor(private readonly playbackWindow: () => PlaybackRequestWindow | undefined) {}

  get inFlight(): number {
    return this.#active.size
  }

  get capacity(): number {
    return MAX_ACTIVE_REQUESTS
  }

  request(request: Request): Promise<void> {
    if (request.signal.aborted) return Promise.reject(request.signal.reason)
    const previous = this.#jobs.get(request.segmentId)
    if (previous) return previous.done

    const hold = this.#holds.get(request.scope)
    const blocked = this.#blockedHold(request, hold)
    if (blocked) {
      this.#reportHold(request, blocked)
      return Promise.reject(blocked.error)
    }

    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const job: Job = {
      ...request,
      done: promise,
      resolve,
      reject,
      firstAudio: false,
      onAbort: () => this.cancel(request.segmentId, request.signal.reason),
    }
    this.#jobs.set(job.segmentId, job)
    job.signal.addEventListener("abort", job.onAbort, { once: true })
    if (hold && !hold.closed) this.#reportHold(job, hold)
    else job.onStatus?.("queued")
    this.pump()
    return promise
  }

  cancel(
    segmentId: string,
    reason: unknown = new DOMException("Playback changed", "AbortError"),
  ): void {
    const job = this.#jobs.get(segmentId)
    if (!job) return
    this.#settle(job, reason, true)
    job.attempt?.abort(reason)
  }

  retainActive(current?: string, next?: string): void {
    for (const job of this.#active) {
      if (
        job.segmentId !== current &&
        job.segmentId !== next &&
        this.#jobs.get(job.segmentId) === job
      ) {
        this.cancel(job.segmentId)
      }
    }
    this.pump()
  }

  cancelAll(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    for (const id of this.#jobs.keys()) this.cancel(id)
  }

  pump(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const window = this.playbackWindow()
    if (!window?.current || this.#active.size >= MAX_ACTIVE_REQUESTS) return

    const current = this.#jobs.get(window.current)
    const eligible =
      window.currentReady || current?.firstAudio ? [window.current, window.next] : [window.current]
    let wakeAt = Infinity
    for (const id of eligible) {
      if (!id || this.#active.size >= MAX_ACTIVE_REQUESTS) continue
      window.admit?.(id)
      const job = this.#jobs.get(id)
      if (!job || job.attempt) continue
      const hold = this.#holds.get(job.scope)
      const blocked = this.#blockedHold(job, hold)
      if (blocked) {
        this.#reportHold(job, blocked)
        this.#settle(job, blocked.error, true)
        continue
      }
      if (hold && !hold.closed && hold.until > Date.now()) {
        wakeAt = Math.min(wakeAt, hold.until)
        continue
      }
      if (hold?.probe) continue
      if (hold) hold.probe = job
      void this.#start(job)
    }
    if (Number.isFinite(wakeAt)) {
      this.#timer = setTimeout(
        () => this.pump(),
        Math.min(MAX_TIMER_MS, Math.max(1, wakeAt - Date.now())),
      )
    }
  }

  async #start(job: Job): Promise<void> {
    const attempt = new AbortController()
    job.attempt = attempt
    job.firstAudio = false
    this.#active.add(job)
    const timer = setTimeout(
      () => attempt.abort(new Error("TTS response timed out")),
      ATTEMPT_TIMEOUT_MS,
    )
    try {
      await job.run(attempt, () => {
        if (job.firstAudio || attempt.signal.aborted) return
        job.firstAudio = true
        this.pump()
      })
      attempt.signal.throwIfAborted()
      if (this.#holds.get(job.scope)?.probe === job) {
        this.#holds.delete(job.scope)
      }
      this.#settle(job)
    } catch (error) {
      if (this.#jobs.get(job.segmentId) === job) this.#handleFailure(job, error)
    } finally {
      clearTimeout(timer)
      this.#active.delete(job)
      job.attempt = undefined
      const hold = this.#holds.get(job.scope)
      if (hold?.probe === job) hold.probe = undefined
      this.pump()
    }
  }

  #handleFailure(job: Job, error: unknown): void {
    const failure = classifyTtsFailure(error)
    const hold = this.#holds.get(job.scope)
    const blocked = this.#blockedHold(job, hold)
    if (blocked && hold?.probe !== job) {
      this.#reportHold(job, blocked)
      this.#settle(job, blocked.error, true)
      return
    }
    if (failure.reason === "failed") {
      this.#settle(job, failure, true)
      if (hold?.probe === job) this.#holdScope(job, { ...hold, probe: undefined, closed: true })
      return
    }

    const rateLimit = failure.reason === "rate-limited"
    const closed = !rateLimit || job.firstAudio || hold?.probe === job || hold?.closed === true
    const delay = failure.retryAfterMs ?? (rateLimit ? DEFAULT_COOLDOWN_MS : undefined)
    this.#holdScope(job, {
      error: failure,
      until: Math.max(delay === undefined ? 0 : Date.now() + delay, hold?.until ?? 0),
      // A late 429 from another request must leave a recovery probe in control.
      probe: closed ? undefined : hold?.probe,
      closed,
      explicitOnly: delay === undefined || (rateLimit && hold?.explicitOnly === true),
    })
  }

  #holdScope(job: Job, hold: Hold): void {
    this.#holds.set(job.scope, hold)
    if (hold.closed) {
      const scopes = this.#failedCycles.get(job.cycle) ?? new Map<string, Hold>()
      scopes.set(job.scope, hold)
      this.#failedCycles.set(job.cycle, scopes)
    }
    for (const pending of this.#jobs.values()) {
      if (pending.scope !== job.scope || (pending.attempt && pending !== job)) continue
      if (hold.closed && pending.cycle !== job.cycle) continue
      this.#reportHold(pending, hold)
      if (hold.closed) this.#settle(pending, hold.error, true)
    }
  }

  #blockedHold(request: Request, hold: Hold | undefined): Hold | undefined {
    const failed = this.#failedCycles.get(request.cycle)?.get(request.scope)
    if (failed) return failed
    if (!hold?.closed) return undefined
    if (hold.explicitOnly && request.cycle.kind !== "explicit") return hold
    return hold.until > Date.now() ? hold : undefined
  }

  #reportHold(request: Request, hold: Hold): void {
    const reason = hold.error.reason
    if (reason !== "failed") {
      request.onStatus?.(reason, hold.until || undefined)
    }
  }

  #settle(job: Job, error?: unknown, failed = false): void {
    if (this.#jobs.get(job.segmentId) !== job) return
    this.#jobs.delete(job.segmentId)
    job.signal.removeEventListener("abort", job.onAbort)
    if (failed) job.reject(error)
    else job.resolve()
  }
}

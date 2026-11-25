import { liveWarn } from "../util/live-log"

export class LiveKeepalive {
  #timer: ReturnType<typeof setInterval> | undefined
  #lastActivity = 0
  readonly #now: () => number

  constructor(
    private readonly deps: {
      thresholdMs: number
      tickMs: number
      send: () => void
      isStreaming: () => boolean
      setInterval?: typeof setInterval
      clearInterval?: typeof clearInterval
      now?: () => number
    },
  ) {
    this.#now = deps.now ?? Date.now
  }

  start(): void {
    this.stop()
    this.noteActivity()
    const schedule = this.deps.setInterval ?? setInterval
    this.#timer = schedule(() => this.#tick(), this.deps.tickMs)
  }

  stop(): void {
    if (this.#timer === undefined) return
    const clear = this.deps.clearInterval ?? clearInterval
    clear(this.#timer)
    this.#timer = undefined
  }

  noteActivity(): void {
    this.#lastActivity = this.#now()
  }

  #tick(): void {
    if (this.deps.isStreaming() || this.#now() - this.#lastActivity < this.deps.thresholdMs) return
    this.noteActivity()
    try {
      this.deps.send()
    } catch {
      liveWarn("keepalive-send-failed")
    }
  }
}

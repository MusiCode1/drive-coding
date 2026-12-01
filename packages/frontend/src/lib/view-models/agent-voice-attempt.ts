import {
  leaseAgentVoice,
  startAgentVoice,
  stopAgentVoice,
} from "$lib/adapters/voice/agent-voice.js"
import {
  type RealtimeVoiceCall,
  type RealtimeVoiceEvent,
  startRealtimeVoiceCall,
} from "$lib/engines/realtime-voice-call.js"

const RENEW_INTERVAL_MS = 20_000

/** Owns capture, WebRTC and the provider lease across the asynchronous setup stages. */
export class AgentVoiceAttempt {
  readonly #id = crypto.randomUUID()
  readonly #controller = new AbortController()
  #call?: RealtimeVoiceCall
  #requested = false
  #renewal?: ReturnType<typeof setTimeout>
  #onPageHide?: () => void

  constructor(
    readonly agentId: string,
    readonly sessionId: string,
    private readonly isCurrent: (attempt: AgentVoiceAttempt) => boolean,
  ) {}

  async start(options: {
    getInstructions: () => string
    getVoice: () => string | undefined
    onEvent: (event: RealtimeVoiceEvent) => void
    onStop: () => void
  }): Promise<void> {
    this.#onPageHide = options.onStop
    window.addEventListener("pagehide", options.onStop)
    const call = await startRealtimeVoiceCall({
      attemptId: this.#id,
      signal: this.#controller.signal,
      negotiate: async (sdp) => {
        if (!this.isCurrent(this)) throw new Error("Voice attempt cancelled")
        this.#requested = true
        await leaseAgentVoice(this.agentId, this.sessionId, this.#id, "reserve")
        if (!this.isCurrent(this)) {
          // Stop may have reached the provider before the reservation was created.
          void this.#stopProvider()
          throw new Error("Voice attempt cancelled")
        }
        return startAgentVoice(
          this.agentId,
          this.sessionId,
          sdp,
          options.getInstructions(),
          options.getVoice(),
          this.#id,
        )
      },
      onEvent: (event) => {
        if (this.isCurrent(this)) options.onEvent(event)
      },
      onNativeStop: options.onStop,
    })
    if (this.isCurrent(this)) this.#call = call
    else call.stop()
  }

  renew(onError: (message: string) => void, delay = RENEW_INTERVAL_MS): void {
    this.#renewal = setTimeout(async () => {
      if (!this.isCurrent(this)) return
      try {
        const nextExpiry = await leaseAgentVoice(this.agentId, this.sessionId, this.#id, "renew")
        if (this.isCurrent(this)) this.renew(onError, Math.min(RENEW_INTERVAL_MS, nextExpiry / 3))
      } catch (error) {
        if (this.isCurrent(this)) onError(error instanceof Error ? error.message : String(error))
      }
    }, delay)
  }

  setMicEnabled(enabled: boolean): void {
    this.#call?.setMicEnabled(enabled)
  }

  async stop(): Promise<void> {
    clearTimeout(this.#renewal)
    if (this.#onPageHide) window.removeEventListener("pagehide", this.#onPageHide)
    this.#controller.abort()
    this.#call?.stop()
    if (this.#requested) await this.#stopProvider()
  }

  #stopProvider(): Promise<void> {
    // The provider connection's lease will stop the call if the transport is unavailable.
    return stopAgentVoice(this.agentId, this.sessionId, this.#id).catch(() => {})
  }
}

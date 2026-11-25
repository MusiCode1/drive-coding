/**
 * live-session.ts — Live session engine (provider-agnostic, no adapters).
 *
 * Slice: live-ears, Commit 4.
 */

import type {
  LiveCommand,
  LiveEvent,
  LiveProvider,
  LiveSession,
} from "@drive-coding/core/voice/live-types"
import {
  liveInfo,
  liveNoteAction,
  liveNoteAudioOut,
  liveNoteInbound,
  liveNotePausedFrame,
  liveNoteSessionStarted,
  liveNoteTranscript,
  liveResetCounters,
  liveSetPaused,
  liveSetState,
  liveWarn,
} from "../util/live-log"
import { LiveAudioForwarder } from "./live-audio-forward"
import { LiveKeepalive } from "./live-keepalive"
import {
  type CloseInfo,
  closeLiveSession,
  connectOnce,
  LiveReconnector,
  type ReconnectTrigger,
} from "./live-reconnect"
import { appendTranscript, type LiveTranscriptEntry } from "./live-transcript"

export type { LiveTranscriptEntry } from "./live-transcript"

export type LiveConnector = {
  fetchToken(opts?: {
    resumeHandle?: string
  }): Promise<{ token: string; model: string; sessionConfig: Record<string, unknown> }>
  provider: LiveProvider
}

export type LiveSessionState = "closed" | "connecting" | "open" | "error"

export type LiveSpeechFilter = {
  ingest(frame: Float32Array): readonly Float32Array[] | Promise<readonly Float32Array[]>
  reset(): void
  load?(): Promise<void>
}

type TranscriptHandler = (entry: LiveTranscriptEntry) => void
type ActionHandler = (action: { id: string; name: string; args: Record<string, unknown> }) => void
type StateHandler = (state: LiveSessionState) => void
type ReconnectedHandler = (info: { resumed: boolean; trigger: ReconnectTrigger }) => void
type ConnectionLostHandler = (close: CloseInfo | undefined) => void

export class LiveSessionEngine {
  readonly #connection: { connector: LiveConnector; connectTimeoutMs: number }
  readonly #frames: {
    on(event: "frame", h: (f: Float32Array) => void): () => void
    stop(): Promise<void>
  }
  readonly #audioSink?: { enqueue(pcm: Uint8Array): void; stop(): void }
  readonly #audioForward: LiveAudioForwarder
  readonly #keepalive?: LiveKeepalive
  readonly #reconnector: LiveReconnector
  #gen = 0

  #state: LiveSessionState = "closed"
  #paused = false
  readonly transcript: LiveTranscriptEntry[] = []
  /** F2 — bumped by close(); guards every resumption point inside open(). */
  #openEpoch = 0
  #session: LiveSession | null = null
  #unsubFrame: (() => void) | null = null

  readonly #transcriptHandlers = new Set<TranscriptHandler>()
  readonly #actionHandlers = new Set<ActionHandler>()
  readonly #stateHandlers = new Set<StateHandler>()
  readonly #reconnectedHandlers = new Set<ReconnectedHandler>()
  readonly #connectionLostHandlers = new Set<ConnectionLostHandler>()

  constructor(deps: {
    connector: LiveConnector
    frames: { on(event: "frame", h: (f: Float32Array) => void): () => void; stop(): Promise<void> }
    connectTimeoutMs?: number
    keepaliveMs?: number | null
    audioSink?: { enqueue(pcm: Uint8Array): void; stop(): void }
    speechFilter?: LiveSpeechFilter
  }) {
    this.#connection = {
      connector: deps.connector,
      connectTimeoutMs: deps.connectTimeoutMs ?? 20_000,
    }
    this.#frames = deps.frames
    this.#audioSink = deps.audioSink
    this.#audioForward = new LiveAudioForwarder({
      filter: deps.speechFilter,
      isPaused: () => this.#paused,
      send: (session, cmd) => this.#send(session, cmd),
    })
    if (deps.keepaliveMs !== null) {
      this.#keepalive = new LiveKeepalive({
        thresholdMs: deps.keepaliveMs ?? 25_000,
        tickMs: 5_000,
        isStreaming: () => this.#audioForward.streaming,
        send: () => this.#send(this.#session, { type: "keepalive" }),
      })
    }
    this.#reconnector = new LiveReconnector({
      ...this.#connection,
      eventSinkFor: (gen) => (event) => this.#route(event, gen),
      nextGen: () => ++this.#gen,
      detach: () => this.#detach(),
      onSwap: (session, info) => {
        this.#attach(session)
        for (const handler of this.#reconnectedHandlers) handler(info)
      },
      onLost: (close) => {
        this.#cleanupSession()
        this.setPaused(false)
        this.#reconnector.reset()
        const gen = this.#gen
        this.#setState("error")
        for (const handler of this.#connectionLostHandlers) {
          // State and loss listeners can synchronously close the engine.
          if (gen !== this.#gen) break
          handler(close)
        }
      },
      sendNow: (cmd) => this.#send(this.#session, cmd),
    })
  }

  get state(): LiveSessionState {
    return this.#state
  }

  on(event: "transcript", h: TranscriptHandler): () => void
  on(event: "action", h: ActionHandler): () => void
  on(event: "state", h: StateHandler): () => void
  on(event: "reconnected", h: ReconnectedHandler): () => void
  on(event: "connection_lost", h: ConnectionLostHandler): () => void
  on(
    event: "transcript" | "action" | "state" | "reconnected" | "connection_lost",
    h:
      | TranscriptHandler
      | ActionHandler
      | StateHandler
      | ReconnectedHandler
      | ConnectionLostHandler,
  ): () => void {
    if (event === "transcript") {
      this.#transcriptHandlers.add(h as TranscriptHandler)
      return () => this.#transcriptHandlers.delete(h as TranscriptHandler)
    }
    if (event === "action") {
      this.#actionHandlers.add(h as ActionHandler)
      return () => this.#actionHandlers.delete(h as ActionHandler)
    }
    if (event === "reconnected") {
      this.#reconnectedHandlers.add(h as ReconnectedHandler)
      return () => this.#reconnectedHandlers.delete(h as ReconnectedHandler)
    }
    if (event === "connection_lost") {
      this.#connectionLostHandlers.add(h as ConnectionLostHandler)
      return () => this.#connectionLostHandlers.delete(h as ConnectionLostHandler)
    }
    this.#stateHandlers.add(h as StateHandler)
    return () => this.#stateHandlers.delete(h as StateHandler)
  }

  async open(): Promise<void> {
    if (this.#state === "connecting" || this.#state === "open") return
    const epoch = ++this.#openEpoch
    const gen = ++this.#gen
    this.#reconnector.reset()
    liveResetCounters()
    this.transcript.length = 0
    this.#setState("connecting")

    // F2 / NBug17: cancellation covers the token and provider gaps, and a
    // terminal event invalidates the attempt even if the provider resolves.
    const isCancelled = () => epoch !== this.#openEpoch
    try {
      const session = await connectOnce({
        ...this.#connection,
        onEvent: (event) => this.#route(event, gen),
        isCancelled,
      })
      if (isCancelled()) {
        closeLiveSession(session)
        return
      }

      this.#attach(session)
      this.#unsubFrame = this.#frames.on("frame", (frame) => this.#onFrame(frame))
      this.#setState("open")
    } catch (err) {
      if (epoch !== this.#openEpoch) return
      liveWarn("connect-failed", { err: String(err instanceof Error ? err.message : err) })
      this.#cleanupSession()
      this.#setState("error")
    }
  }

  close(): void {
    this.#openEpoch++
    this.#reconnector.cancel()
    this.#paused = false
    this.#cleanupSession()
    this.#setState("closed")
  }

  /** Pause mic forwarding without stopping capture or closing the socket. */
  setPaused(paused: boolean): void {
    this.#paused = paused
    liveSetPaused(paused)
    if (paused) this.#audioForward.endAudioStream(this.#session)
  }

  #onFrame(frame: Float32Array): void {
    if (this.#paused) {
      liveNotePausedFrame()
      return
    }
    if (this.#session) this.#audioForward.forward(frame, this.#session)
  }

  /** Immediate tool response — does not wait for agent turn (§B.2). */
  sendActionResult(id: string, name: string, result: unknown): void {
    if (this.#reconnector.switching) {
      liveWarn("reconnect-action-result-dropped")
      return
    }
    this.#send(this.#session, { type: "action_result", id, name, result })
  }

  sendContext(text: string, channel: "speakable" | "silent"): void {
    liveInfo("context", {
      channel,
      n: text.length,
      head: text.slice(0, 60).replaceAll("\n", " "),
    })
    const cmd = { type: "context", text, channel } as const
    if (this.#reconnector.switching) this.#reconnector.queueContext(cmd)
    else this.#send(this.#session, cmd)
  }

  #setState(next: LiveSessionState): void {
    this.#state = next
    liveSetState(next)
    for (const h of this.#stateHandlers) h(next)
  }

  #send(session: LiveSession | null, cmd: LiveCommand): void {
    if (!session || this.#session !== session) return
    session.send(cmd)
    this.#keepalive?.noteActivity()
  }

  #attach(session: LiveSession): void {
    this.#session = session
    this.#audioForward.setSession(session)
    this.#keepalive?.start()
  }

  #detach(): void {
    const session = this.#session
    this.#session = null
    this.#audioForward.setSession(null)
    this.#keepalive?.stop()
    if (session) closeLiveSession(session)
  }

  #cleanupSession(): void {
    this.#gen++
    this.#unsubFrame?.()
    this.#unsubFrame = null
    this.#audioSink?.stop()
    this.#detach()
    void this.#frames.stop()
  }

  #route(event: LiveEvent, gen: number): void {
    if (gen !== this.#gen) return
    if (this.#reconnector.switching) {
      this.#reconnector.onAttemptEvent(gen, event)
      return
    }
    if (event.type === "error" || event.type === "closed") {
      const close =
        event.type === "closed"
          ? { code: event.code, reason: event.reason }
          : { reason: event.message }
      if (this.#state === "open") {
        this.#reconnector.start("unexpected_close", close)
      } else {
        // A terminal event invalidates an in-flight open even if connect() later resolves.
        if (event.type === "error") liveWarn("error", { message: event.message })
        else liveInfo("closed", { reason: event.reason ?? "" })
        this.#openEpoch++
        this.#cleanupSession()
        this.#setState(event.type === "error" ? "error" : "closed")
      }
      return
    }
    if (event.type === "resumption") {
      this.#reconnector.noteResumption(event.handle, event.resumable)
    } else if (event.type === "go_away") {
      if (this.#state === "open") this.#reconnector.onGoAway(event.timeLeftMs)
    } else if (this.#session || event.type === "session_started") {
      this.#handleEvent(event)
    }
  }

  #handleEvent(event: LiveEvent): void {
    switch (event.type) {
      case "session_started":
        liveNoteSessionStarted()
        break
      case "transcript": {
        liveNoteTranscript(event.role, event.text, event.final)
        const landed = appendTranscript(this.transcript, {
          role: event.role,
          text: event.text,
          final: event.final,
        })
        // copy, like the turn_done branch below — never hand out the live ref
        for (const h of this.#transcriptHandlers) h({ ...landed })
        break
      }
      case "action":
        liveNoteAction(event.name, event.id)
        for (const h of this.#actionHandlers) {
          h({ id: event.id, name: event.name, args: event.args })
        }
        break
      case "audio":
        liveNoteAudioOut(event.pcm.byteLength)
        this.#audioSink?.enqueue(event.pcm)
        break
      case "interrupted":
        liveNoteInbound("interrupted")
        this.#audioSink?.stop()
        break
      case "turn_done": {
        liveNoteInbound("turn_done", { role: event.role })
        const last = this.transcript.at(-1)
        if (last && last.role === event.role) {
          last.final = true
          for (const h of this.#transcriptHandlers) h({ ...last })
        }
        break
      }
      case "usage":
        liveNoteInbound("usage", {
          total: event.totalTokens,
          prompt: event.promptTokens,
        })
        break
      default:
        break
    }
  }
}

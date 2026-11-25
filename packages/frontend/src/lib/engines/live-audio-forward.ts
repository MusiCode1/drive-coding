import type { LiveCommand, LiveSession } from "@drive-coding/core/voice/live-types"
import { float32ToInt16LE } from "@drive-coding/core/voice/pcm"
import { liveInfo } from "../util/live-log"
import type { LiveSpeechFilter } from "./live-session"

export class LiveAudioForwarder {
  #session: LiveSession | null = null
  #streaming = false

  constructor(
    private readonly deps: {
      filter?: LiveSpeechFilter
      isPaused: () => boolean
      send: (session: LiveSession, command: LiveCommand) => void
    },
  ) {}

  get streaming(): boolean {
    return this.#streaming
  }

  setSession(session: LiveSession | null): void {
    this.#session = session
    this.#streaming = false
  }

  forward(frame: Float32Array, session: LiveSession): void {
    const filter = this.deps.filter
    if (filter) {
      void this.#forwardFiltered(frame, session, filter)
      return
    }
    this.#sendAudio(session, frame)
  }

  async #forwardFiltered(
    frame: Float32Array,
    session: LiveSession,
    filter: LiveSpeechFilter,
  ): Promise<void> {
    let batches: readonly Float32Array[]
    try {
      batches = await filter.ingest(frame)
    } catch {
      batches = [frame]
    }
    if (this.deps.isPaused() || this.#session !== session || batches.length === 0) {
      this.endAudioStream(session)
      return
    }
    for (const chunk of batches) this.#sendAudio(session, chunk)
  }

  #sendAudio(session: LiveSession, frame: Float32Array): void {
    this.deps.send(session, { type: "audio", pcm: float32ToInt16LE(frame) })
    if (this.#session === session) this.#streaming = true
  }

  /** Auto-VAD: pausing the stream for >1s requires audioStreamEnd. */
  endAudioStream(session: LiveSession | null): void {
    if (!session || this.#session !== session || !this.#streaming) return
    this.#streaming = false
    liveInfo("audio-stream-end")
    this.deps.send(session, { type: "audio_stream_end" })
  }
}

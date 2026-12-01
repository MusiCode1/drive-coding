/**
 * MicFrames — standalone AudioWorklet mic capture for Live PCM streaming.
 *
 * Independent of WakeWordEngine (no ONNX). Outputs Float32Array frames
 * at 16kHz, 1280 samples (80ms) per frame.
 *
 * Slice: live-ears, Commit 0.
 */

import { liveInfo } from "../util/live-log"
import { openPcmCapture, type PcmCapture } from "./pcm-capture.js"

export type MicFrame = Float32Array

const SAMPLE_RATE = 16_000
const FRAME_SIZE = 1280

type Handler<T> = (payload: T) => void

function createEmitter<Events extends Record<string, unknown>>() {
  const listeners = new Map<string, Set<Handler<unknown>>>()
  return {
    on<K extends keyof Events>(event: K, handler: Handler<Events[K]>): () => void {
      const key = event as string
      if (!listeners.has(key)) listeners.set(key, new Set())
      listeners.get(key)?.add(handler as Handler<unknown>)
      return () => listeners.get(key)?.delete(handler as Handler<unknown>)
    },
    emit<K extends keyof Events>(event: K, payload: Events[K]): void {
      const set = listeners.get(event as string)
      if (set) for (const h of Array.from(set)) h(payload)
    },
  }
}

function computeRms(chunk: Float32Array): number {
  let sum = 0
  for (let i = 0; i < chunk.length; i++) {
    const s = chunk[i] ?? 0
    sum += s * s
  }
  return Math.sqrt(sum / chunk.length)
}

type MicFramesEvents = {
  frame: MicFrame
  level: number
}

type CaptureAttempt = { controller: AbortController; capture?: PcmCapture }

export class MicFrames {
  readonly sampleRate = SAMPLE_RATE

  readonly #emitter = createEmitter<MicFramesEvents>()
  #level = 0
  #attempt: CaptureAttempt | null = null

  get level(): number {
    return this.#level
  }

  on(event: "frame", handler: (f: MicFrame) => void): () => void
  on(event: "level", handler: (rms: number) => void): () => void
  // The impl signature takes a UNION of the two handler types, not a handler of
  // the union: under strictFunctionTypes `(f: MicFrame) => void` is NOT
  // assignable to `(p: MicFrame | number) => void` (params are contravariant),
  // so the old form left overload 1 incompatible with its own implementation.
  on(
    event: "frame" | "level",
    handler: ((f: MicFrame) => void) | ((rms: number) => void),
  ): () => void {
    if (event === "frame") {
      return this.#emitter.on("frame", handler as Handler<MicFrame>)
    }
    return this.#emitter.on("level", handler as Handler<number>)
  }

  async start(deviceId?: string | null): Promise<void> {
    if (this.#attempt) return
    const attempt: CaptureAttempt = { controller: new AbortController() }
    this.#attempt = attempt
    try {
      const capture = await openPcmCapture({
        deviceId,
        sampleRate: SAMPLE_RATE,
        frameSize: FRAME_SIZE,
        signal: attempt.controller.signal,
        onFrame: (frame) => {
          this.#level = computeRms(frame)
          this.#emitter.emit("frame", frame)
          this.#emitter.emit("level", this.#level)
        },
      })
      attempt.controller.signal.throwIfAborted()
      attempt.capture = capture
      liveInfo("mic-context", { requested: SAMPLE_RATE, actual: capture.sampleRate })
    } catch (error) {
      if (this.#attempt === attempt) this.#attempt = null
      throw error
    }
  }

  async stop(): Promise<void> {
    const attempt = this.#attempt
    this.#attempt = null
    this.#level = 0
    attempt?.controller.abort()
    await attempt?.capture?.stop()
  }
}

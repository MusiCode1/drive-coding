/**
 * WakeWordEngine — מנוע wake-word מלא: טעינת מודלים + מיקרופון + pipeline.
 *
 * מקביל ל-WakeWordDetector ב-POC (wake-word-lib.js:344).
 * Renames: WakeWordDetector→WakeWordEngine, לפי קונבנציות FE.
 *
 * Events: ready, frame, level, vadStart, vadEnd, detect, score, error.
 * אין $state כאן — זה engine, לא VM.
 */

import * as ort from "onnxruntime-web/wasm"
import { ONNX_WASM_PATHS } from "../onnx-assets.js"
import { openPcmCapture, type PcmCapture } from "../pcm-capture.js"
import { computeRms, FRAME_SIZE, SAMPLE_RATE } from "./audio-math.js"
import { createScorePipeline } from "./pipeline.js"
import type { WakeWordConfig, WakeWordEventMap } from "./types.js"
import { DETECT_THRESHOLD, MODEL_FILE_MAP, VAD_THRESHOLD } from "./types.js"
import { createVadState, runVadStep } from "./vad.js"

// single-thread mode — עוקף COOP/COEP שאינן מוגדרות (לקח מה-POC)
ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = ONNX_WASM_PATHS

// ─── Tiny event emitter ───────────────────────────────────────────────────────

type Handler<T> = (payload: T) => void

function createEmitter<Events extends Record<string, unknown>>() {
  const listeners = new Map<string, Set<Handler<unknown>>>()
  return {
    on<K extends keyof Events>(event: K, handler: Handler<Events[K]>): () => void {
      const key = event as string
      if (!listeners.has(key)) listeners.set(key, new Set())
      listeners.get(key)!.add(handler as Handler<unknown>)
      return () => listeners.get(key)?.delete(handler as Handler<unknown>)
    },
    off<K extends keyof Events>(event: K, handler: Handler<Events[K]>): void {
      listeners.get(event as string)?.delete(handler as Handler<unknown>)
    },
    emit<K extends keyof Events>(event: K, payload: Events[K]): void {
      const set = listeners.get(event as string)
      if (set) for (const h of Array.from(set)) h(payload)
    },
  }
}

type MicAttempt = {
  controller: AbortController
  pipeline: ReturnType<typeof createScorePipeline>
  vadState: ReturnType<typeof createVadState>
  capture?: PcmCapture
}

// ─── WakeWordEngine ───────────────────────────────────────────────────────────

export class WakeWordEngine {
  private readonly config: Required<WakeWordConfig> & {
    detectThreshold: number
    vadThreshold: number
  }
  private readonly emitter = createEmitter<WakeWordEventMap>()
  private models: {
    melspec: ort.InferenceSession
    embedding: ort.InferenceSession
    vad: ort.InferenceSession
    classifiers: Record<string, ort.InferenceSession>
  } | null = null
  private mic: MicAttempt | null = null
  #loadFailed = false

  /** true when load() failed. Mirrors LiveVad.loadFailed. */
  get loadFailed(): boolean {
    return this.#loadFailed
  }

  // runtime state
  private frameIdx = 0
  private isSpeech = false
  private hangover = 0
  private vadStartFrame: number | null = null
  private cooling = false
  private queue: Promise<void> = Promise.resolve()

  constructor(config: WakeWordConfig) {
    this.config = {
      thresholds: {},
      cooldownMs: 2000,
      vadHangoverFrames: 12,
      gain: 1.0,
      deviceId: null,
      ...config,
      detectThreshold: config.thresholds?.detect ?? DETECT_THRESHOLD,
      vadThreshold: config.thresholds?.vad ?? VAD_THRESHOLD,
    }
  }

  on<K extends keyof WakeWordEventMap>(
    event: K,
    handler: Handler<WakeWordEventMap[K]>,
  ): () => void {
    return this.emitter.on(event, handler)
  }

  off<K extends keyof WakeWordEventMap>(event: K, handler: Handler<WakeWordEventMap[K]>): void {
    this.emitter.off(event, handler)
  }

  get frameIndex(): number {
    return this.frameIdx
  }

  async load(): Promise<void> {
    if (this.models) return
    try {
      const base = this.config.baseAssetUrl.replace(/\/+$/, "")
      const opts = { executionProviders: ["wasm"] as const }
      const url = (f: string) => `${base}/${f}`

      const [melspec, embedding, vad] = await Promise.all([
        ort.InferenceSession.create(url("melspectrogram.onnx"), opts),
        ort.InferenceSession.create(url("embedding_model.onnx"), opts),
        ort.InferenceSession.create(url("silero_vad.onnx"), opts),
      ])

      const classifiers: Record<string, ort.InferenceSession> = {}
      for (const kw of this.config.keywords) {
        const file = MODEL_FILE_MAP[kw]
        if (!file) throw new Error(`No model file for keyword "${kw}"`)
        classifiers[kw] = await ort.InferenceSession.create(url(file), opts)
      }

      this.models = { melspec, embedding, vad, classifiers }
      this.emitter.emit("ready", undefined as never)
    } catch (err) {
      this.#loadFailed = true
      this.emitter.emit("error", err instanceof Error ? err : new Error(String(err)))
    }
  }

  async start(deviceId?: string | null): Promise<void> {
    if (!this.models) throw new Error("call load() before start()")
    if (this.mic) return
    this.resetRuntime()
    const { melspec, embedding, classifiers } = this.models
    const attempt: MicAttempt = {
      controller: new AbortController(),
      pipeline: createScorePipeline({ melModel: melspec, embModel: embedding, classifiers, ortRef: ort }),
      vadState: createVadState(ort),
    }
    const { signal } = attempt.controller
    this.mic = attempt
    try {
      attempt.capture = await openPcmCapture({
        deviceId,
        sampleRate: SAMPLE_RATE,
        frameSize: FRAME_SIZE,
        signal,
        gain: this.config.gain,
        onFrame: (frame) => {
          this.queue = this.queue
            .then(() => {
              if (!signal.aborted) return this.onFrame(frame, attempt)
            })
            .catch((error: unknown) => {
              if (!signal.aborted) {
                this.emitter.emit("error", error instanceof Error ? error : new Error(String(error)))
              }
            })
        },
      })
      signal.throwIfAborted()
    } catch (error) {
      if (this.mic === attempt) this.mic = null
      throw error
    }
  }

  async stop(): Promise<void> {
    const attempt = this.mic
    this.mic = null
    attempt?.controller.abort()
    await attempt?.capture?.stop()
  }

  setGain(v: number): void {
    this.mic?.capture?.setGain(v)
  }

  private resetRuntime(): void {
    this.frameIdx = 0
    this.isSpeech = false
    this.hangover = 0
    this.vadStartFrame = null
    this.cooling = false
  }

  private async onFrame(frame: Float32Array, attempt: MicAttempt): Promise<void> {
    if (!this.models) return
    const { signal } = attempt.controller
    this.frameIdx++

    // (0) raw frame — לmrecord/capture
    this.emitter.emit("frame", frame)

    // (1) loudness — כל frame
    this.emitter.emit("level", computeRms(frame))

    // (2) VAD
    const prob = await runVadStep(this.models.vad, frame, attempt.vadState, ort)
    if (signal.aborted) return
    const speaking = prob > this.config.vadThreshold
    if (speaking) {
      if (!this.isSpeech) {
        this.vadStartFrame = this.frameIdx
        this.emitter.emit("vadStart", undefined as never)
      }
      this.isSpeech = true
      this.hangover = this.config.vadHangoverFrames
    } else if (this.isSpeech) {
      this.hangover--
      if (this.hangover <= 0) {
        this.isSpeech = false
        const frames = this.vadStartFrame != null ? this.frameIdx - this.vadStartFrame : null
        this.emitter.emit("vadEnd", { frames })
      }
    }

    // (3) scores → detect (gated by VAD + cooldown)
    const scores = await attempt.pipeline.push(frame)
    if (signal.aborted) return
    if (scores) {
      this.emitter.emit("score", { scores })
      for (const name in scores) {
        const score = scores[name] ?? 0
        if (score > this.config.detectThreshold && this.isSpeech && !this.cooling) {
          this.cooling = true
          const since = this.vadStartFrame != null ? this.frameIdx - this.vadStartFrame : null
          this.emitter.emit("detect", { keyword: name, score, sinceVadStart: since })
          setTimeout(() => {
            if (!signal.aborted) this.cooling = false
          }, this.config.cooldownMs)
        }
      }
    }
  }
}

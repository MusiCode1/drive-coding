import type { TtsProvider, TtsRequest } from "@drive-coding/core/voice/tts-types"
import {
  observePlaybackRequest,
  type PlaybackRequestProgress,
} from "@drive-coding/voice-kit/playback-request-observation"
import type { TtsPlaybackCycle, TtsRequestQueue } from "@drive-coding/voice-kit/tts-request-queue"
import { consumeTtsAudio } from "./consume-tts-audio"

export function requestPlaybackAudio(
  queue: TtsRequestQueue,
  segmentId: string,
  provider: TtsProvider,
  request: TtsRequest & { signal: AbortSignal },
  cycle: TtsPlaybackCycle,
  prepare: (stream: ReadableStream<Uint8Array>, attempt: AbortController) => Promise<void>,
): Promise<void> {
  const scope = `${provider.format === "pcm" ? "google" : "elevenlabs"}:${request.modelId ?? ""}`
  const report = observePlaybackRequest(queue, segmentId, request.text)
  let progress: PlaybackRequestProgress | undefined
  const show = report
    ? (value: PlaybackRequestProgress, retryAt?: number) => {
        progress = value
        report(value, retryAt)
      }
    : undefined

  return queue
    .request({
      segmentId,
      scope,
      cycle,
      signal: request.signal,
      onStatus: show,
      async run(attempt, onAudio) {
        let cached = false
        show?.("sent")
        const stream = await provider.synthesize({
          ...request,
          signal: attempt.signal,
          onProgress: show
            ? (value) => {
                if (value === "cached") cached = true
              }
            : undefined,
        })
        await consumeTtsAudio(
          stream,
          attempt,
          () => {
            show?.("receiving")
            onAudio()
          },
          (tracked) => prepare(tracked, attempt),
        )
        show?.(cached ? "cached" : "complete")
      },
    })
    .catch((error: unknown) => {
      if (request.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        show?.("cancelled")
      } else if (
        progress !== "rate-limited" &&
        progress !== "quota-exhausted" &&
        progress !== "authorization"
      ) {
        show?.("failed")
      }
      throw error
    })
}

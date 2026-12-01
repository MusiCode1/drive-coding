import type { TtsProvider, TtsRequest } from "@drive-coding/core/voice/tts-types"
import type { PlaybackSegmentDisplay } from "$lib/features/playback-segments/playback-segment-display.svelte"
import { consumeTtsAudio } from "./consume-tts-audio"
import type { TtsPlaybackCycle, TtsRequestQueue } from "./tts-request-queue"

export function requestPlaybackAudio(
  queue: TtsRequestQueue,
  item: { id: string; display: PlaybackSegmentDisplay },
  provider: TtsProvider,
  request: TtsRequest & { signal: AbortSignal },
  cycle: TtsPlaybackCycle,
  showProviderProgress: boolean,
  prepare: (stream: ReadableStream<Uint8Array>, attempt: AbortController) => Promise<void>,
): Promise<void> {
  const scope = `${provider.format === "pcm" ? "google" : "elevenlabs"}:${request.modelId ?? ""}`
  const show = item.display.begin(request.text)

  return queue
    .request({
      segmentId: item.id,
      scope,
      cycle,
      signal: request.signal,
      onStatus: show,
      async run(attempt, onAudio) {
        let cached = false
        show("sent")
        const stream = await provider.synthesize({
          ...request,
          signal: attempt.signal,
          onProgress: showProviderProgress
            ? (value) => {
                if (value === "cached") cached = true
              }
            : undefined,
        })
        await consumeTtsAudio(
          stream,
          attempt,
          () => {
            show("receiving")
            onAudio()
          },
          (tracked) => prepare(tracked, attempt),
        )
        show(cached ? "cached" : "complete")
      },
    })
    .catch((error: unknown) => {
      if (request.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        show("cancelled")
      } else if (
        item.display.progress !== "rate-limited" &&
        item.display.progress !== "quota-exhausted" &&
        item.display.progress !== "authorization"
      ) {
        show("failed")
      }
      throw error
    })
}

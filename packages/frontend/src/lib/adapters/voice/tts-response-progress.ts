import type { TtsRequestProgress } from "@drive-coding/core/voice/tts-types"

export function notifyTtsProgress(
  report: (progress: TtsRequestProgress) => void,
  progress: TtsRequestProgress,
): void {
  try {
    report(progress)
  } catch {
    // Observation cannot interrupt synthesis or stream delivery.
  }
}

export function observeTtsResponse(
  body: ReadableStream<Uint8Array>,
  report: (progress: TtsRequestProgress) => void,
  cached: boolean,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let receivedAudio = false
  let cancelled = false

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const result = await reader.read()
          if (cancelled) return
          if (result.done) {
            reader.releaseLock()
            notifyTtsProgress(
              report,
              signal?.aborted
                ? "cancelled"
                : receivedAudio
                  ? cached
                    ? "cached"
                    : "complete"
                  : "failed",
            )
            controller.close()
            return
          }
          if (!receivedAudio && result.value.byteLength > 0) {
            receivedAudio = true
            notifyTtsProgress(report, "receiving")
          }
          controller.enqueue(result.value)
        } catch (error) {
          if (cancelled) return
          reader.releaseLock()
          notifyTtsProgress(report, signal?.aborted ? "cancelled" : "failed")
          controller.error(error)
        }
      },
      async cancel(reason) {
        cancelled = true
        notifyTtsProgress(report, "cancelled")
        try {
          await reader.cancel(reason)
        } finally {
          reader.releaseLock()
        }
      },
    },
    { highWaterMark: 0 },
  )
}

/** Keep the request running until the audio consumer observes EOF, an error, or cancellation. */
export async function consumeTtsAudio(
  audio: ReadableStream<Uint8Array>,
  attempt: AbortController,
  onFirstAudio: () => void,
  prepare: (stream: ReadableStream<Uint8Array>) => Promise<void>,
): Promise<void> {
  const signal = attempt.signal
  const reader = audio.getReader()
  const finished = Promise.withResolvers<void>()
  void finished.promise.catch(() => {})
  let stopped = false
  let hasAudio = false

  const cleanup = () => {
    reader.releaseLock()
    signal.removeEventListener("abort", onAbort)
  }
  const cancel = async (reason: unknown) => {
    if (stopped) return
    stopped = true
    attempt.abort(reason)
    try {
      await reader.cancel(reason)
    } finally {
      cleanup()
      finished.reject(reason)
    }
  }

  let controller: ReadableStreamDefaultController<Uint8Array>
  const onAbort = () => {
    if (stopped) return
    controller.error(signal.reason)
    void cancel(signal.reason).catch(() => {})
  }
  const stream = new ReadableStream<Uint8Array>(
    {
      start(target) {
        controller = target
        signal.addEventListener("abort", onAbort, { once: true })
      },
      async pull(target) {
        try {
          const result = await reader.read()
          if (stopped) return
          if (result.done) {
            stopped = true
            cleanup()
            if (!hasAudio) {
              const error = new Error("TTS returned empty audio")
              target.error(error)
              finished.reject(error)
            } else {
              target.close()
              finished.resolve()
            }
            return
          }
          if (!hasAudio && result.value.byteLength > 0) {
            hasAudio = true
            onFirstAudio()
          }
          target.enqueue(result.value)
        } catch (error) {
          if (stopped) return
          stopped = true
          cleanup()
          target.error(error)
          finished.reject(error)
        }
      },
      cancel(reason) {
        return cancel(reason ?? new DOMException("Audio consumption stopped", "AbortError"))
      },
    },
    { highWaterMark: 0 },
  )

  if (signal.aborted) onAbort()
  try {
    signal.throwIfAborted()
    await prepare(stream)
    await finished.promise
  } catch (error) {
    await cancel(error).catch(() => {})
    // When the abort handler already started cleanup, wait for the source to close.
    await finished.promise.catch(() => {})
    throw error
  }
}

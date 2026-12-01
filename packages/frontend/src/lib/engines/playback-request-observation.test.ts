import { expect, test, vi } from "vitest"
import { observePlaybackRequest, observePlaybackRequests } from "./playback-request-observation"
import { requestPlaybackAudio } from "./request-playback-audio"
import { TtsRequestQueue } from "./tts-request-queue"

test("an absent or detached listener leaves no request reporter", () => {
  const queue = new TtsRequestQueue(() => undefined)
  expect(observePlaybackRequest(queue, "segment")).toBeUndefined()
  const listener = vi.fn()
  const unsubscribe = observePlaybackRequests(queue, listener)
  const report = observePlaybackRequest(queue, "segment")
  expect(report).toBeTypeOf("function")
  unsubscribe()
  report?.("receiving")
  expect(listener).not.toHaveBeenCalled()
  expect(observePlaybackRequest(queue, "segment")).toBeUndefined()
})

test.each([false, true])("playback survives with observation enabled=%s", async (enabled) => {
  const queue = new TtsRequestQueue(() => ({
    current: "segment",
    currentReady: false,
  }))
  const listener = vi.fn()
  if (enabled) {
    observePlaybackRequests(queue, () => {
      throw new Error("broken display")
    })
    observePlaybackRequests(queue, listener)
  }
  const synthesize = vi.fn(
    async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Uint8Array.of(7, 8))
          controller.close()
        },
      }),
  )
  const bytes: number[] = []
  await requestPlaybackAudio(
    queue,
    "segment",
    { format: "mp3", synthesize },
    { text: "test", voiceId: "test", signal: new AbortController().signal },
    { kind: "automatic" },
    async (audio) => {
      bytes.push(...new Uint8Array(await new Response(audio).arrayBuffer()))
    },
  )
  expect(bytes).toEqual([7, 8])
  expect(synthesize).toHaveBeenCalledWith(
    expect.objectContaining({ onProgress: enabled ? expect.any(Function) : undefined }),
  )
  expect(listener.mock.calls.map(([event]) => event.progress)).toEqual(
    enabled ? ["queued", "sent", "receiving", "complete"] : [],
  )
})

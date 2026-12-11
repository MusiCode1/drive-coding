import { type TtsPlaybackCycle, TtsRequestQueue } from "@drive-coding/voice-kit/tts-request-queue"
import { describe, expect, it } from "vitest"
import { ttsRequestRuntime } from "$lib/adapters/voice/tts-request-runtime"
import { consumeTtsAudio } from "./consume-tts-audio"

async function settle() {
  for (let i = 0; i < 16; i++) await Promise.resolve()
}

function syntheticAudio() {
  let target!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      target = controller
    },
  })
  return {
    stream,
    send: () => target.enqueue(new Uint8Array([1, 2])),
    finish: () => target.close(),
  }
}

function readAudio(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader()
  return new ReadableStream({
    async pull(controller) {
      const row = await reader.read()
      if (row.done) controller.close()
      else controller.enqueue(row.value)
    },
  }).pipeTo(new WritableStream())
}

describe("shared playback request queue", () => {
  it("plays 69 pieces in order with at most two streaming requests and one piece prepared ahead", async () => {
    let cursor = 0
    const cycle: TtsPlaybackCycle = { kind: "automatic" }
    const queue = new TtsRequestQueue(
      () => ({
        current: String(cursor),
        next: String(cursor + 1),
        currentReady: ready.has(cursor),
      }),
      ttsRequestRuntime,
    )
    const available = Array.from({ length: 69 }, syntheticAudio)
    const ready = new Set<number>()
    const started: number[] = []
    const played: number[] = []
    let active = 0
    let peak = 0
    const owner = new AbortController()

    const jobs = available.map(({ stream }, id) =>
      queue.request({
        segmentId: String(id),
        signal: owner.signal,
        cycle,
        scope: "google:test",
        async run(attempt, onAudio) {
          started.push(id)
          active++
          peak = Math.max(peak, active)
          try {
            await consumeTtsAudio(stream, attempt, onAudio, readAudio)
            ready.add(id)
          } finally {
            active--
          }
        },
      }),
    )

    expect(started).toEqual([0])
    available[0]?.send()
    await settle()
    expect(started).toEqual([0, 1])

    available[1]?.send()
    available[1]?.finish()
    await jobs[1]
    expect(ready.has(0)).toBe(false)
    expect(started).toEqual([0, 1])

    available[0]?.finish()
    await jobs[0]
    for (; cursor < available.length; cursor++) {
      queue.pump()
      const next = available[cursor + 1]
      expect(ready.has(cursor)).toBe(true)
      played.push(cursor)
      if (next && !ready.has(cursor + 1)) {
        next.send()
        next.finish()
        await jobs[cursor + 1]
      }
      expect(started.length).toBeLessThanOrEqual(cursor + 2)
    }
    await Promise.all(jobs)

    expect(peak).toBe(2)
    expect(active).toBe(0)
    expect(started).toHaveLength(69)
    expect(played).toEqual(available.map((_, index) => index))
  })
})

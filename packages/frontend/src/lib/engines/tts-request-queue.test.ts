import { afterEach, describe, expect, it, vi } from "vitest"
import { consumeTtsAudio } from "./consume-tts-audio"
import { classifyTtsFailure, TtsRequestFailure } from "./tts-request-failure"
import { type TtsPlaybackCycle, TtsRequestQueue } from "./tts-request-queue"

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

afterEach(() => vi.useRealTimers())

describe("shared playback request queue", () => {
  it("plays 69 pieces in order with at most two streaming requests and one piece prepared ahead", async () => {
    let cursor = 0
    const cycle: TtsPlaybackCycle = { kind: "automatic" }
    const queue = new TtsRequestQueue(() => ({
      current: String(cursor),
      next: String(cursor + 1),
      currentReady: ready.has(cursor),
    }))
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

  it("waits for cancellation of an existing stream before starting the new selection", async () => {
    let cursor = "first"
    const cycle: TtsPlaybackCycle = { kind: "automatic" }
    const queue = new TtsRequestQueue(() => ({
      current: cursor,
      next: "second",
      currentReady: false,
    }))
    const owner = new AbortController()
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const run = vi.fn(async () => {})
    const previous = queue.request({
      segmentId: "first",
      cycle,
      scope: "g",
      signal: owner.signal,
      async run(_attempt, firstAudio) {
        firstAudio()
        await first.promise
      },
    })
    void previous.catch(() => {})
    const pending = queue.request({
      segmentId: "second",
      cycle,
      scope: "g",
      signal: owner.signal,
      async run() {
        await second.promise
      },
    })
    void pending.catch(() => {})
    expect(run).not.toHaveBeenCalled()

    queue.cancelAll()
    cursor = "selected"
    const selected = queue.request({
      segmentId: "selected",
      cycle,
      scope: "g",
      signal: owner.signal,
      run,
    })
    expect(run).not.toHaveBeenCalled()
    first.resolve()
    await selected
    second.resolve()
    await settle()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("pauses the scope and opens a single recovery attempt at Retry-After", async () => {
    vi.useFakeTimers()
    const cycle: TtsPlaybackCycle = { kind: "automatic" }
    const queue = new TtsRequestQueue(() => ({ current: "a", next: "b", currentReady: true }))
    const owner = new AbortController()
    const probe = Promise.withResolvers<void>()
    const request = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new TtsRequestFailure("rate-limited", 429, 1_000))
      .mockReturnValueOnce(probe.promise)
    const first = queue.request({
      segmentId: "a",
      cycle,
      scope: "model",
      signal: owner.signal,
      run: request,
    })
    await settle()
    const later = vi.fn(async () => {})
    const second = queue.request({
      segmentId: "b",
      cycle,
      scope: "model",
      signal: owner.signal,
      run: later,
    })

    await vi.advanceTimersByTimeAsync(999)
    expect(request).toHaveBeenCalledTimes(1)
    expect(later).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledTimes(2)
    expect(later).not.toHaveBeenCalled()
    probe.resolve()
    await Promise.all([first, second])
    expect(later).toHaveBeenCalledTimes(1)
  })

  it("never admits the next request while playback is paused", async () => {
    let paused = false
    const cycle: TtsPlaybackCycle = { kind: "automatic" }
    const queue = new TtsRequestQueue(() =>
      paused
        ? undefined
        : {
            current: "a",
            next: "b",
            currentReady: false,
          },
    )
    const firstChunk = Promise.withResolvers<void>()
    const firstEnd = Promise.withResolvers<void>()
    const { signal } = new AbortController()
    const first = queue.request({
      segmentId: "a",
      cycle,
      scope: "model",
      signal,
      async run(_, onAudio) {
        await firstChunk.promise
        onAudio()
        await firstEnd.promise
      },
    })
    const run = vi.fn(async () => {})
    const next = queue.request({ segmentId: "b", cycle, scope: "model", signal, run })
    paused = true
    firstChunk.resolve()
    await settle()
    expect(run).not.toHaveBeenCalled()
    paused = false
    queue.pump()
    await next
    firstEnd.resolve()
    await first
    expect(run).toHaveBeenCalledOnce()
  })

  it.each(["Retry-After", "RetryInfo"])(
    "stops only the failed cycle after two 429s and opens the next cycle at %s",
    async (source) => {
      vi.useFakeTimers()
      let current = "a"
      const cycle: TtsPlaybackCycle = { kind: "automatic" }
      const queue = new TtsRequestQueue(() => ({ current, next: "b", currentReady: false }))
      const { signal } = new AbortController()
      const failure =
        source === "Retry-After"
          ? classifyTtsFailure("Try later", 429, "1")
          : classifyTtsFailure('{"error":{"code":429,"details":[{"retryDelay":"1s"}]}}')
      const run = vi.fn(async () => {
        throw failure
      })
      const later = vi.fn(async () => {})
      const request = (segmentId: string, playbackCycle: TtsPlaybackCycle, synthesize = later) =>
        queue.request({ segmentId, cycle: playbackCycle, scope: "model", signal, run: synthesize })

      const first = request("a", cycle, run)
      const pending = request("b", cycle)
      const rejected = Promise.allSettled([first, pending])
      await settle()
      await vi.advanceTimersByTimeAsync(999)
      expect(run).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(await rejected).toEqual([
        { status: "rejected", reason: failure },
        { status: "rejected", reason: failure },
      ])
      expect(run).toHaveBeenCalledTimes(2)
      expect(later).not.toHaveBeenCalled()

      current = "next-cycle"
      await vi.advanceTimersByTimeAsync(999)
      await expect(request(current, { kind: "automatic" })).rejects.toBe(failure)
      await expect(request(current, { kind: "explicit" })).rejects.toBe(failure)
      expect(later).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(request(current, cycle)).rejects.toBe(failure)
      await request(current, { kind: "automatic" })
      current = "late-from-old-cycle"
      await expect(request(current, cycle)).rejects.toBe(failure)
      expect(later).toHaveBeenCalledOnce()
    },
  )

  it.each([
    classifyTtsFailure("Unauthorized", 401),
    classifyTtsFailure('{"detail":{"status":"insufficient_credits"}}', 402),
  ])("allows one new explicit probe after $reason", async (failure) => {
    vi.useFakeTimers()
    const current = "first"
    const queue = new TtsRequestQueue(() => ({ current, next: "b", currentReady: true }))
    const { signal } = new AbortController()
    const run = vi.fn<() => Promise<void>>().mockRejectedValue(failure)
    const request = (segmentId: string, cycle: TtsPlaybackCycle) =>
      queue.request({ segmentId, cycle, scope: "model", signal, run })

    await expect(request(current, { kind: "automatic" })).rejects.toBe(failure)
    queue.cancelAll()
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(request(current, { kind: "automatic" })).rejects.toBe(failure)
    expect(run).toHaveBeenCalledOnce()

    const explicit: TtsPlaybackCycle = { kind: "explicit" }
    const failedProbe = Promise.allSettled([request(current, explicit), request("b", explicit)])
    expect(await failedProbe).toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ])
    await expect(request(current, explicit)).rejects.toBe(failure)
    await expect(request(current, { kind: "automatic" })).rejects.toBe(failure)
    expect(run).toHaveBeenCalledTimes(2)

    const interrupted: TtsPlaybackCycle = { kind: "explicit" }
    run.mockRejectedValueOnce(new Error("network unavailable"))
    const interruptedProbe = Promise.allSettled([
      request(current, interrupted),
      request("b", interrupted),
    ])
    const [probeResult, queuedResult] = await interruptedProbe
    expect(probeResult).toMatchObject({ status: "rejected", reason: { reason: "failed" } })
    expect(queuedResult).toEqual({ status: "rejected", reason: failure })
    expect(run).toHaveBeenCalledTimes(3)

    run.mockResolvedValue(undefined)
    await request(current, { kind: "explicit" })
    await request(current, { kind: "automatic" })
    expect(run).toHaveBeenCalledTimes(5)
  })

  it("stops waiting jobs for a daily quota while a different model remains eligible", async () => {
    vi.useFakeTimers()
    let cursor = "a"
    const cycle: TtsPlaybackCycle = { kind: "automatic" }
    const queue = new TtsRequestQueue(() => ({ current: cursor, next: "b", currentReady: false }))
    const owner = new AbortController()
    const failure = new TtsRequestFailure("quota-exhausted", 429, 30_000)
    const first = queue.request({
      segmentId: "a",
      cycle,
      scope: "google:one",
      signal: owner.signal,
      async run() {
        throw failure
      },
    })
    const blocked = vi.fn(async () => {})
    const rest = queue.request({
      segmentId: "b",
      cycle,
      scope: "google:one",
      signal: owner.signal,
      run: blocked,
    })
    const trapped = await Promise.allSettled([first, rest])
    expect(trapped).toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ])
    expect(blocked).not.toHaveBeenCalled()

    cursor = "different"
    await queue.request({
      segmentId: cursor,
      cycle,
      scope: "google:two",
      signal: owner.signal,
      run: blocked,
    })
    expect(blocked).toHaveBeenCalledTimes(1)

    queue.cancelAll()
    cursor = "after-stop"
    const next = (kind: TtsPlaybackCycle["kind"]) =>
      queue.request({
        segmentId: cursor,
        cycle: { kind },
        scope: "google:one",
        signal: owner.signal,
        run: blocked,
      })
    await vi.advanceTimersByTimeAsync(29_999)
    await expect(next("automatic")).rejects.toBe(failure)
    await expect(next("explicit")).rejects.toBe(failure)
    expect(blocked).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await next("explicit")
    expect(blocked).toHaveBeenCalledTimes(2)
  })
})

describe("TTS provider response classification", () => {
  it("distinguishes credits, authentication, rate limiting, and model-specific daily quota", () => {
    expect(classifyTtsFailure('{"detail":{"status":"quota_exceeded"}}', 401).reason).toBe(
      "quota-exhausted",
    )
    expect(classifyTtsFailure("Unauthorized", 401).reason).toBe("authorization")
    expect(classifyTtsFailure("Try later", 429, "2")).toMatchObject({
      reason: "rate-limited",
      retryAfterMs: 2000,
    })
    expect(
      classifyTtsFailure(
        new Error(
          '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel"}]},{"retryDelay":"35s"}]}}',
        ),
        undefined,
        undefined,
        Date.parse("2026-03-08T06:00:00Z"),
      ),
    ).toMatchObject({ reason: "quota-exhausted", retryAfterMs: 7_200_000 })
  })
})

import { expect, test, vi } from "vitest"
import {
  observePlaybackRequest,
  observePlaybackRequests,
} from "../../src/playback-request-observation"
import { createRequestQueue } from "./tts-request-fixture"

test("an absent or detached listener leaves no request reporter", () => {
  const queue = createRequestQueue(() => undefined)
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

test("a throwing listener leaves later listeners and the sequence intact", () => {
  const queue = createRequestQueue(() => undefined)
  const otherQueue = createRequestQueue(() => undefined)
  const collect = vi.fn()
  observePlaybackRequests(queue, () => {
    throw new Error("broken display")
  })
  observePlaybackRequests(queue, collect)
  expect(observePlaybackRequest(otherQueue, "segment")).toBeUndefined()
  const first = observePlaybackRequest(queue, "segment", "first")
  const second = observePlaybackRequest(queue, "segment")
  first?.("queued")
  first?.("receiving")
  second?.("complete")
  expect(collect.mock.calls.map(([event]) => [event.progress, event.text])).toEqual([
    ["queued", "first"],
    ["receiving", "first"],
    ["complete", undefined],
  ])
  const [queued, receiving, complete] = collect.mock.calls.map(([event]) => event.sequence)
  expect(queued).toBe(receiving)
  expect(complete).toBeGreaterThan(queued)
})

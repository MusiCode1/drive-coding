import type { LiveConnectOpts } from "@drive-coding/core/voice/live-types"
import type { LiveConnectParameters } from "@google/genai"
import { afterEach, expect, it, vi } from "vitest"
import { geminiLive } from "./gemini.js"

const connect = vi.fn()

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    live = { connect }
  },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it.each([false, true])("closes a late SDK session once (close throws: %s)", async (throws) => {
  vi.useFakeTimers()
  let callbacks!: LiveConnectParameters["callbacks"]
  const close = vi.fn(() => {
    if (throws) throw new Error("transport already closed")
  })
  let resolveSdk!: (session: { close: typeof close }) => void
  connect.mockImplementation((params: LiveConnectParameters) => {
    callbacks = params.callbacks
    return new Promise((resolve) => {
      resolveSdk = resolve
    })
  })
  const onEvent = vi.fn<LiveConnectOpts["onEvent"]>()
  const connecting = geminiLive.connect({
    credential: "synthetic",
    model: "synthetic",
    providerConfig: {},
    connectTimeoutMs: 30,
    onEvent,
  })
  const rejection = expect(connecting).rejects.toThrow("live connect timed out after 30ms")
  await vi.advanceTimersByTimeAsync(30)
  await rejection

  callbacks.onmessage({
    serverContent: { outputTranscription: { text: "too late" } },
    text: undefined,
    data: undefined,
  })
  resolveSdk({ close })
  await vi.advanceTimersByTimeAsync(0)
  expect(close).toHaveBeenCalledOnce()
  expect(onEvent).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

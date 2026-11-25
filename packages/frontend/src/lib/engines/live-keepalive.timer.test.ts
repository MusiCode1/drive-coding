import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest"
import { liveWarn } from "../util/live-log"
import { LiveKeepalive } from "./live-keepalive"

vi.mock("../util/live-log", () => ({ liveWarn: vi.fn() }))

describe("LiveKeepalive", () => {
  let keepalive: LiveKeepalive
  let send: Mock<() => void>
  let streaming: boolean

  beforeEach(() => {
    vi.useFakeTimers()
    send = vi.fn<() => void>()
    streaming = false
    keepalive = new LiveKeepalive({
      thresholdMs: 25_000,
      tickMs: 5_000,
      send,
      isStreaming: () => streaming,
    })
    keepalive.start()
  })

  afterEach(() => {
    keepalive.stop()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it("sends a keepalive within 30 seconds of idle, including with the mic paused", () => {
    vi.advanceTimersByTime(30_000)
    expect(send).toHaveBeenCalledOnce()
  })

  it("does not send soon after outgoing activity between timer ticks", () => {
    vi.advanceTimersByTime(4_999)
    keepalive.noteActivity()
    vi.advanceTimersByTime(20_001)
    expect(send).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5_000)
    expect(send).toHaveBeenCalledOnce()
  })

  it("does not end a streaming input", () => {
    streaming = true
    vi.advanceTimersByTime(30_000)
    expect(send).not.toHaveBeenCalled()
    streaming = false
    vi.advanceTimersByTime(5_000)
    expect(send).toHaveBeenCalledOnce()
  })

  it("does not send after stop", () => {
    keepalive.stop()
    vi.advanceTimersByTime(60_000)
    expect(send).not.toHaveBeenCalled()
  })

  it("warns and survives a send that throws", () => {
    send.mockImplementationOnce(() => {
      throw new Error("closed")
    })
    expect(() => vi.advanceTimersByTime(30_000)).not.toThrow()
    expect(liveWarn).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(30_000)
    expect(send).toHaveBeenCalledTimes(2)
  })
})

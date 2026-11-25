import type { LiveConnectOpts, LiveEvent, LiveSession } from "@drive-coding/core/voice/live-types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as log from "../util/live-log"
import { LiveSessionEngine, type LiveSpeechFilter } from "./live-session"

const secret = "SECRET-HANDLE-engine"
const session = () => ({ send: vi.fn<LiveSession["send"]>(), close: vi.fn() })

function setup(speechFilter?: LiveSpeechFilter) {
  const sessions: ReturnType<typeof session>[] = []
  const events: ((event: LiveEvent) => void)[] = []
  const connect = vi.fn(async (opts: LiveConnectOpts) => {
    events.push(opts.onEvent)
    const socket = session()
    sessions.push(socket)
    opts.onEvent({ type: "session_started" })
    return socket
  })
  const fetchToken = vi.fn(async (_opts?: { resumeHandle?: string }) => ({
    token: "test",
    model: "test",
    sessionConfig: {},
  }))
  let onFrame: ((frame: Float32Array) => void) | undefined
  const frames = {
    on: vi.fn((_event: "frame", listener: (frame: Float32Array) => void) => {
      onFrame = listener
      return () => {
        onFrame = undefined
      }
    }),
    stop: vi.fn(async () => {}),
  }
  const engine = new LiveSessionEngine({
    frames,
    speechFilter,
    connector: {
      fetchToken,
      provider: {
        id: "fake",
        connect,
        inputSampleRate: 16_000,
        outputSampleRate: 24_000,
        supportsSilentContext: true,
      },
    },
  })
  const reconnected = vi.fn()
  const lost = vi.fn()
  const states: string[] = []
  engine.on("reconnected", reconnected)
  engine.on("connection_lost", lost)
  engine.on("state", (state) => states.push(state))
  const emit = (event: LiveEvent, attempt = 0) => events[attempt]?.(event)
  const resumable = (resumable = true) => emit({ type: "resumption", handle: secret, resumable })
  const kill = (attempt = 0) => {
    emit({ type: "error", message: "socket gone" }, attempt)
    emit({ type: "closed", code: 1006, reason: "socket gone" }, attempt)
  }
  return {
    engine,
    sessions,
    emit,
    kill,
    resumable,
    connect,
    fetchToken,
    reconnected,
    lost,
    states,
    frames,
    frame: () => onFrame?.(new Float32Array([0.5])),
  }
}

function assertNotLogged(calls: unknown, handle: string): void {
  if (JSON.stringify(calls).includes(handle)) throw new Error("resumption handle was logged")
}

describe("LiveSessionEngine reconnect", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("never calls provider.connect after close during token mint", async () => {
    const { engine, fetchToken, connect } = setup()
    const token = { token: "test", model: "test", sessionConfig: {} }
    let resolveToken!: (value: typeof token) => void
    fetchToken.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveToken = resolve
      }),
    )

    const opening = engine.open()
    expect(fetchToken).toHaveBeenCalledOnce()
    expect(engine.state).toBe("connecting")
    engine.close()
    resolveToken(token)
    await opening

    expect(connect).not.toHaveBeenCalled()
    expect(engine.state).toBe("closed")
  })

  it("renews on goAway while preserving state, transcript, and paused keepalive", async () => {
    const h = setup()
    const info = vi.spyOn(log, "liveInfo")
    const warn = vi.spyOn(log, "liveWarn")
    await h.engine.open()
    h.emit({ type: "transcript", role: "assistant", text: "Test", final: true })
    h.engine.setPaused(true)
    h.resumable()
    h.emit({ type: "go_away", timeLeftMs: 50_000 })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.fetchToken.mock.calls).toEqual([[], [{ resumeHandle: secret }]])
    expect(h.reconnected).toHaveBeenCalledWith({ trigger: "go_away", resumed: true })
    expect(h.states).toEqual(["connecting", "open"])
    expect(h.engine.transcript).toMatchObject([{ text: "Test" }])
    h.emit({ type: "transcript", role: "assistant", text: "stale", final: true })
    expect(h.engine.transcript).toHaveLength(1)
    h.frame()
    expect(h.sessions[1]?.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.sessions[1]?.send).toHaveBeenCalledExactlyOnceWith({ type: "keepalive" })
    assertNotLogged([...info.mock.calls, ...warn.mock.calls], secret)
    expect(() => assertNotLogged([["reconnect", { handle: secret }]], secret)).toThrow("was logged")
  })

  it.each(["resumable", "deadline", "closed"] as const)(
    "keeps sending during goAway wait until %s",
    async (trigger) => {
      const h = setup()
      await h.engine.open()
      h.resumable()
      h.resumable(false)
      h.emit({ type: "go_away", timeLeftMs: 5_000 })
      h.engine.on("action", ({ id, name }) => h.engine.sendActionResult(id, name, "ok"))
      h.emit({ type: "action", id: "tool", name: "test", args: {} })
      h.engine.sendContext("old", "silent")
      expect(h.sessions[0]?.send.mock.calls).toEqual([
        [{ type: "action_result", id: "tool", name: "test", result: "ok" }],
        [{ type: "context", text: "old", channel: "silent" }],
      ])
      await vi.advanceTimersByTimeAsync(3_499)
      expect(h.fetchToken).toHaveBeenCalledTimes(1)
      if (trigger === "resumable") h.resumable()
      if (trigger === "closed") h.kill()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.reconnected).toHaveBeenCalledExactlyOnceWith({
        trigger: trigger === "closed" ? "unexpected_close" : "go_away",
        resumed: true,
      })
      expect(h.fetchToken).toHaveBeenCalledTimes(2)
    },
  )

  it("coalesces error then closed and flushes context after the swap handler", async () => {
    const h = setup()
    await h.engine.open()
    h.resumable()
    h.engine.on("reconnected", () => h.engine.sendContext("from handler", "silent"))
    h.kill()
    h.engine.sendContext("queued", "speakable")
    h.engine.sendActionResult("old-tool", "test", "ok")
    h.frame()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.fetchToken).toHaveBeenCalledTimes(2)
    expect(h.states).toEqual(["connecting", "open"])
    expect(h.frames.stop).not.toHaveBeenCalled()
    expect(h.sessions[1]?.send.mock.calls).toEqual([
      [{ type: "context", text: "from handler", channel: "silent" }],
      [{ type: "context", text: "queued", channel: "speakable" }],
    ])
  })

  it("skips the next handle attempt after a close-code event and code-less rejection", async () => {
    const h = setup()
    await h.engine.open()
    h.resumable()
    h.connect.mockImplementationOnce(async ({ onEvent }) => {
      const reason = "BidiGenerateContent session not found"
      onEvent({ type: "closed", code: 1008, reason })
      throw new Error(reason)
    })
    h.kill()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.reconnected).toHaveBeenCalledExactlyOnceWith({
      trigger: "unexpected_close",
      resumed: false,
    })
    expect(h.fetchToken.mock.calls).toEqual([[], [{ resumeHandle: secret }], []])
    h.kill(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.fetchToken.mock.calls).toEqual([[], [{ resumeHandle: secret }], [], []])
  })

  it("enters error and unpauses after all retries fail", async () => {
    const h = setup()
    await h.engine.open()
    h.engine.setPaused(true)
    h.fetchToken.mockRejectedValue(new Error("mint down"))
    h.kill()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.fetchToken).toHaveBeenCalledTimes(3)
    expect(h.engine.state).toBe("error")
    expect(log.liveSnapshot().paused).toBe(false)
    expect(h.lost).toHaveBeenCalledOnce()
    expect(h.reconnected).not.toHaveBeenCalled()
  })

  it("closes a late session silently and reopens without the previous handle", async () => {
    const h = setup()
    await h.engine.open()
    h.resumable()
    const late = session()
    let resolveLate: (value: typeof late) => void = () => {}
    h.connect.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLate = resolve
      }),
    )
    h.kill()
    await vi.advanceTimersByTimeAsync(0)
    h.engine.close()
    await h.engine.open()
    resolveLate(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(late.close).toHaveBeenCalledOnce()
    expect(h.reconnected).not.toHaveBeenCalled()
    expect(h.lost).not.toHaveBeenCalled()
    expect(h.engine.state).toBe("open")
    h.kill(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.fetchToken.mock.calls).toEqual([[], [{ resumeHandle: secret }], [], []])
    expect(h.reconnected).toHaveBeenCalledExactlyOnceWith({
      trigger: "unexpected_close",
      resumed: false,
    })
  })

  it("continues swapping when the stale transport throws on close", async () => {
    const h = setup()
    await h.engine.open()
    h.sessions[0]?.close.mockImplementation(() => {
      throw new Error("already closed")
    })
    h.kill()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.reconnected).toHaveBeenCalledOnce()
  })

  it("cancels a retry delay on deliberate close", async () => {
    const h = setup()
    await h.engine.open()
    h.fetchToken.mockRejectedValue(new Error("mint down"))
    h.kill()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.fetchToken).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)
    h.engine.close()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(h.fetchToken).toHaveBeenCalledTimes(2)
    expect(h.reconnected).not.toHaveBeenCalled()
    expect(h.lost).not.toHaveBeenCalled()
  })

  it("cancels a scheduled goAway on deliberate close", async () => {
    const h = setup()
    await h.engine.open()
    h.emit({ type: "go_away", timeLeftMs: 5_000 })
    h.engine.close()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(h.engine.state).toBe("closed")
    expect(h.fetchToken).toHaveBeenCalledOnce()
    expect(h.reconnected).not.toHaveBeenCalled()
    expect(h.lost).not.toHaveBeenCalled()
  })

  it("keeps only the latest 20 context messages in order during a swap", async () => {
    const h = setup()
    await h.engine.open()
    h.kill()
    for (let index = 0; index <= 20; index++) h.engine.sendContext(String(index), "silent")
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sessions[1]?.send.mock.calls).toEqual(
      Array.from({ length: 20 }, (_, index) => [
        { type: "context", text: String(index + 1), channel: "silent" },
      ]),
    )
  })

  it("keeps the new audio stream open when the old filter resolves", async () => {
    let resolveOld: (chunks: Float32Array[]) => void = () => {}
    const ingest = vi.fn(
      (frame: Float32Array) => [frame] as Float32Array[] | Promise<Float32Array[]>,
    )
    ingest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve
      }),
    )
    const h = setup({ ingest, reset: vi.fn() })
    await h.engine.open()
    h.frame()
    h.kill()
    await vi.advanceTimersByTimeAsync(0)
    h.frame()
    await vi.advanceTimersByTimeAsync(0)
    resolveOld([])
    await vi.advanceTimersByTimeAsync(0)
    h.engine.setPaused(true)
    expect(h.sessions[0]?.send).not.toHaveBeenCalled()
    expect(h.sessions[1]?.send.mock.calls.map(([cmd]) => cmd.type)).toEqual([
      "audio",
      "audio_stream_end",
    ])
  })
})

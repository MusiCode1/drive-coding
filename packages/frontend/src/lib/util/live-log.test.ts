/**
 * live-log.test.ts — ring + snapshot + speech-edge logging.
 * @vitest-environment jsdom
 */

import { addSink, type LogEntry } from "@drive-coding/core/log"
import type { LiveEvent } from "@drive-coding/core/voice/live-types"
import { afterEach, describe, expect, it, vi } from "vitest"
import { LiveSessionEngine } from "../engines/live-session"
import {
  frameRms,
  liveEvents,
  liveInfo,
  liveNoteMic,
  liveResetCounters,
  liveSetState,
  liveSnapshot,
  resetLiveLogForTests,
} from "./live-log"

describe("live-log", () => {
  afterEach(() => {
    resetLiveLogForTests()
    vi.restoreAllMocks()
  })

  it("records state transitions in the ring", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    liveResetCounters()
    liveSetState("connecting")
    liveSetState("open")
    const events = liveEvents()
    expect(events.map((e) => e.event)).toEqual(["state", "state"])
    expect(events[1]?.detail).toContain("state=open")
    expect(info).toHaveBeenCalled()
  })

  it("shares the existing ring and snapshot with the frontend Live engine", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    let onEvent: ((event: LiveEvent) => void) | undefined
    const engine = new LiveSessionEngine({
      connector: {
        fetchToken: async () => ({ token: "t", model: "m", sessionConfig: {} }),
        provider: {
          id: "fake",
          inputSampleRate: 16_000,
          outputSampleRate: 24_000,
          supportsSilentContext: true,
          connect: async (options) => {
            onEvent = options.onEvent
            return { close: () => {}, send: () => {} }
          },
        },
      },
      frames: { on: () => () => {}, stop: async () => {} },
    })

    try {
      await engine.open()
      onEvent?.({ type: "transcript", role: "user", text: "hello", final: true })

      expect(liveEvents()).toEqual([
        expect.objectContaining({
          event: "state",
          detail: expect.stringContaining("state=connecting"),
        }),
        expect.objectContaining({ event: "token" }),
        expect.objectContaining({ event: "state", detail: expect.stringContaining("state=open") }),
        expect.objectContaining({
          event: "transcript",
          detail: expect.stringContaining("text=hello"),
        }),
      ])
      expect(liveSnapshot()).toMatchObject({
        state: "open",
        inbound: { transcripts: 1, lastType: "transcript" },
      })
    } finally {
      engine.close()
    }
  })

  it("logs speech-start immediately and coalesces later mic ticks", () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    liveResetCounters()
    liveNoteMic({ prob: 0.9, speaking: true, sent: 2, rms: 0.2, failOpen: false })
    liveNoteMic({ prob: 0.8, speaking: true, sent: 1, rms: 0.18, failOpen: false })
    const events = liveEvents()
    expect(events.filter((e) => e.event === "speech-start")).toHaveLength(1)
    expect(events.filter((e) => e.event === "mic")).toHaveLength(0)
    const snap = liveSnapshot()
    expect(snap.framesIn).toBe(2)
    expect(snap.framesSent).toBe(3)
    expect(snap.speaking).toBe(true)
  })

  it("frameRms is 0 for silence and >0 for a signal", () => {
    expect(frameRms(new Float32Array(8))).toBe(0)
    expect(frameRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeGreaterThan(0.4)
  })

  it("forwards to the core logger under fe.live", () => {
    vi.spyOn(console, "info").mockImplementation(() => {})
    const entries: LogEntry[] = []
    const remove = addSink((e) => entries.push(e))
    liveInfo("token", { model: "m" })
    remove()
    expect(entries.some((e) => e.ns === "fe.live" && e.msg === "token")).toBe(true)
  })
})

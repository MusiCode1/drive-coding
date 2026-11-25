/**
 * gemini.test.ts — normalization unit tests (no network).
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import { liveInfo, liveNoteEmptyGemini, liveWarn } from "../../../util/live-log.js"
import { geminiLive, normalizeGeminiFrame, wrapActionResultResponse } from "./gemini.js"

describe("normalizeGeminiFrame()", () => {
  it("maps setupComplete to session_started", () => {
    const events = normalizeGeminiFrame({ setupComplete: { sessionId: "s1" } })
    expect(events).toEqual([{ type: "session_started" }])
  })

  it("does not emit session_started from onopen path (normalizer only)", () => {
    const events = normalizeGeminiFrame({ serverContent: { turnComplete: true } })
    expect(events.some((e) => e.type === "session_started")).toBe(false)
  })

  it("maps input transcription to user transcript", () => {
    const events = normalizeGeminiFrame({
      serverContent: { inputTranscription: { text: "שלום" } },
    })
    expect(events).toEqual([{ type: "transcript", role: "user", text: "שלום", final: false }])
  })

  it("maps toolCall to action events", () => {
    const events = normalizeGeminiFrame({
      toolCall: {
        functionCalls: [{ id: "c1", name: "compose_prompt", args: { text: "auth.test.ts" } }],
      },
    })
    expect(events).toEqual([
      { type: "action", id: "c1", name: "compose_prompt", args: { text: "auth.test.ts" } },
    ])
  })

  it("maps inlineData to audio pcm", () => {
    const pcm = new Uint8Array([1, 2, 3])
    const b64 = Buffer.from(pcm).toString("base64")
    const events = normalizeGeminiFrame({
      serverContent: { modelTurn: { parts: [{ inlineData: { data: b64 } }] } },
    })
    expect(events[0]?.type).toBe("audio")
    if (events[0]?.type === "audio") {
      expect(events[0].pcm).toEqual(pcm)
    }
  })

  it("maps turnComplete to turn_done assistant", () => {
    const events = normalizeGeminiFrame({ serverContent: { turnComplete: true } })
    expect(events).toEqual([{ type: "turn_done", role: "assistant" }])
  })

  it("maps usageMetadata to usage event", () => {
    const events = normalizeGeminiFrame({
      usageMetadata: { totalTokenCount: 100, promptTokenCount: 40 },
    })
    expect(events).toEqual([{ type: "usage", totalTokens: 100, promptTokens: 40 }])
  })

  it("maps usage with only totalTokenCount", () => {
    const events = normalizeGeminiFrame({ usageMetadata: { totalTokenCount: 50 } })
    expect(events).toEqual([{ type: "usage", totalTokens: 50, promptTokens: 0 }])
  })
})

describe("wrapActionResultResponse()", () => {
  it("passes plain objects through unchanged", () => {
    const obj = { status: "sent", count: 2 }
    expect(wrapActionResultResponse(obj)).toBe(obj)
  })

  it("wraps strings", () => {
    expect(wrapActionResultResponse("just-a-string")).toEqual({ value: "just-a-string" })
  })

  it("wraps numbers", () => {
    expect(wrapActionResultResponse(42)).toEqual({ value: 42 })
  })

  it("wraps null", () => {
    expect(wrapActionResultResponse(null)).toEqual({ value: null })
  })

  it("wraps undefined", () => {
    expect(wrapActionResultResponse(undefined)).toEqual({ value: undefined })
  })

  it("wraps arrays — a list is not a protobuf Struct and closes the session", () => {
    const arr = [{ status: "sent" }]
    expect(wrapActionResultResponse(arr)).toEqual({ value: arr })
  })
})

const { connect, sendRealtimeInput } = vi.hoisted(() => ({
  connect: vi.fn(),
  sendRealtimeInput: vi.fn(),
}))

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    live = { connect }
  },
}))

vi.mock("../../../util/live-log.js", () => ({
  liveInfo: vi.fn(),
  liveWarn: vi.fn(),
  liveNoteEmptyGemini: vi.fn(),
}))

describe("normalization for reconnect", () => {
  it.each([
    ["50s", 50_000],
    ["12.5s", 12_500],
    [{ seconds: 12, nanos: 500_000_000 }, 12_500],
    ["unknown", null],
    [undefined, null],
  ])("normalizes a goAway deadline from %j", (timeLeft, timeLeftMs) => {
    expect(normalizeGeminiFrame({ goAway: { timeLeft } })).toEqual([
      { type: "go_away", timeLeftMs },
    ])
  })

  it("preserves resumption status and discards empty handles", () => {
    expect(
      normalizeGeminiFrame({
        sessionResumptionUpdate: { newHandle: "resume-test", resumable: true },
      }),
    ).toEqual([{ type: "resumption", handle: "resume-test", resumable: true }])
    expect(
      normalizeGeminiFrame({
        sessionResumptionUpdate: { newHandle: "", resumable: false },
      }),
    ).toEqual([{ type: "resumption", handle: null, resumable: false }])
  })
})

describe("Gemini Live reconnect boundary", () => {
  afterEach(() => vi.clearAllMocks())

  it("forwards resumption updates without sending the raw message to the logger", async () => {
    connect.mockResolvedValue({ sendRealtimeInput })
    const onEvent = vi.fn()
    const session = await geminiLive.connect({
      credential: "test",
      model: "test",
      providerConfig: {},
      onEvent,
    })
    const secret = "SECRET-HANDLE-adapter"
    connect.mock.calls[0]?.[0].callbacks.onmessage({
      sessionResumptionUpdate: { newHandle: secret, resumable: true },
    })
    expect(onEvent).toHaveBeenCalledWith({ type: "resumption", resumable: true, handle: secret })
    expect(liveNoteEmptyGemini).not.toHaveBeenCalled()
    session.send({ type: "keepalive" })
    expect(sendRealtimeInput).toHaveBeenCalledWith({ audioStreamEnd: true })
  })

  it("keeps provider transport details out of logs when resuming", async () => {
    connect.mockResolvedValue({ sendRealtimeInput })
    const secret = "SECRET-HANDLE-adapter"
    const onEvent = vi.fn()
    await geminiLive.connect({
      credential: "test",
      model: "test",
      providerConfig: { sessionResumption: { handle: secret } },
      onEvent,
    })
    const callbacks = connect.mock.calls[0]?.[0].callbacks
    callbacks.onerror({ message: `request rejected: ${secret}` })
    callbacks.onclose({ code: 1008, reason: `session not found: ${secret}` })
    expect(onEvent).toHaveBeenCalledTimes(2)
    const logs = [...vi.mocked(liveWarn).mock.calls, ...vi.mocked(liveInfo).mock.calls]
    expect(JSON.stringify(logs)).not.toContain(secret)
  })

  it("emits a close code before rejecting a failed connection", async () => {
    connect.mockReturnValue(new Promise(() => {}))
    const onEvent = vi.fn()
    const pending = geminiLive.connect({
      credential: "test",
      model: "test",
      providerConfig: {},
      onEvent,
    })
    const callbacks = connect.mock.calls[0]?.[0].callbacks
    callbacks.onclose({ code: 1008, reason: "session not found" })
    expect(onEvent).toHaveBeenCalledWith({
      type: "closed",
      code: 1008,
      reason: "session not found",
    })
    await expect(pending).rejects.toThrow("session not found")
  })
})

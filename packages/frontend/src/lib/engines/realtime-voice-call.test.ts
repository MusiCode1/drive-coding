/**
 * realtime-voice-call.test.ts — mapping of GPT-Live data-channel events (shapes captured live).
 *
 * Slice: codex-voice-poc.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import { mapDataChannelEvent, startRealtimeVoiceCall } from "./realtime-voice-call"

describe("mapDataChannelEvent", () => {
  it("maps turn.done to a final transcript per role", () => {
    const raw = JSON.stringify({
      type: "turn.done",
      turn: { id: "t1", role: "user", transcript: " כמה קבצים יש בתיקייה " },
    })
    expect(mapDataChannelEvent(raw)).toEqual({
      type: "transcript",
      role: "user",
      text: "כמה קבצים יש בתיקייה",
    })
  })

  it("maps delegation.created to the delegated text", () => {
    const raw = JSON.stringify({
      type: "delegation.created",
      item: {
        id: "item_1",
        type: "delegation",
        target: "client",
        content: [{ type: "input_text", text: "count the files" }],
      },
    })
    expect(mapDataChannelEvent(raw)).toEqual({ type: "delegation", text: "count the files" })
  })

  it("maps error events, preferring the nested message", () => {
    const raw = JSON.stringify({
      type: "error",
      error: { code: "unknown_parameter", message: "Unknown parameter" },
    })
    expect(mapDataChannelEvent(raw)).toEqual({ type: "error", message: "Unknown parameter" })
  })

  it.each([
    ["non-JSON", "not json"],
    ["an unrelated event", JSON.stringify({ type: "session.usage.updated" })],
    [
      "an empty transcript",
      JSON.stringify({ type: "turn.done", turn: { role: "assistant", transcript: " " } }),
    ],
    [
      "an unknown role",
      JSON.stringify({ type: "turn.done", turn: { role: "system", transcript: "x" } }),
    ],
    ["an empty delegation", JSON.stringify({ type: "delegation.created", item: { content: [] } })],
  ])("ignores %s", (_name, raw) => {
    expect(mapDataChannelEvent(raw)).toBeNull()
  })
})

describe("Android realtime microphone", () => {
  afterEach(() => vi.unstubAllGlobals())

  function mockCall() {
    const track = Object.assign(new EventTarget(), { stop: vi.fn(), enabled: true })
    const stream = { getTracks: () => [track] }
    const capture = vi.fn(async () => stream)
    const removeListener = vi.fn(async () => {})
    const microphone = {
      start: vi.fn(async (_options: { session: string }) => {}),
      stop: vi.fn(async (_options: { session: string }) => {}),
      addListener: vi.fn(
        async (_event: string, _listener: (options: { session: string }) => void) => ({
          remove: removeListener,
        }),
      ),
    }
    const closePeer = vi.fn()
    class PeerConnection {
      close = closePeer
      addTrack = vi.fn()
      createDataChannel = () => ({})
      createOffer = async () => ({ sdp: "offer" })
      localDescription = { sdp: "offer" }
      setLocalDescription = async () => {}
      setRemoteDescription = async () => {}
    }
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: capture } })
    vi.stubGlobal("window", {
      Capacitor: { getPlatform: () => "android", Plugins: { ProbeMicrophone: microphone } },
    })
    vi.stubGlobal("RTCPeerConnection", PeerConnection)
    vi.stubGlobal("Audio", class {})
    return { track, stream, capture, microphone, closePeer, removeListener }
  }

  it("releases a microphone permission result delivered after cancellation", async () => {
    const { capture, stream, track, microphone } = mockCall()
    const permission = Promise.withResolvers<typeof stream>()
    capture.mockReturnValueOnce(permission.promise)
    const controller = new AbortController()
    const negotiate = vi.fn(async () => "answer")
    const opening = startRealtimeVoiceCall({
      negotiate,
      onEvent: vi.fn(),
      signal: controller.signal,
    })
    controller.abort()
    permission.resolve(stream)
    await opening
    expect(track.stop).toHaveBeenCalledOnce()
    expect(microphone.start).not.toHaveBeenCalled()
    expect(negotiate).not.toHaveBeenCalled()
  })

  it("immediately releases capture during native permission and stops a late service promotion", async () => {
    const { track, microphone, removeListener } = mockCall()
    const permission = Promise.withResolvers<void>()
    microphone.start.mockReturnValueOnce(permission.promise)
    const controller = new AbortController()
    const negotiate = vi.fn(async () => "answer")
    const opening = startRealtimeVoiceCall({
      negotiate,
      onEvent: vi.fn(),
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(microphone.start).toHaveBeenCalledOnce())
    controller.abort()
    try {
      expect(track.stop).toHaveBeenCalledOnce()
      expect(removeListener).toHaveBeenCalledOnce()
    } finally {
      permission.resolve()
    }
    await opening
    expect(negotiate).not.toHaveBeenCalled()
    expect(microphone.stop).toHaveBeenLastCalledWith(microphone.start.mock.lastCall?.[0])
  })

  it("immediately closes the peer and capture during browser SDP negotiation", async () => {
    const { track, closePeer } = mockCall()
    vi.stubGlobal("window", {})
    const answer = Promise.withResolvers<string>()
    const negotiate = vi.fn(() => answer.promise)
    const controller = new AbortController()
    const opening = startRealtimeVoiceCall({
      negotiate,
      onEvent: vi.fn(),
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(negotiate).toHaveBeenCalledOnce())
    controller.abort()
    try {
      expect(closePeer).toHaveBeenCalledOnce()
      expect(track.stop).toHaveBeenCalledOnce()
    } finally {
      answer.resolve("answer")
    }
    await opening
    expect(track.stop).toHaveBeenCalledOnce()
  })

  it("reports an ended input track and stops capture and the service", async () => {
    const { track, closePeer, microphone } = mockCall()
    const onEvent = vi.fn()
    await startRealtimeVoiceCall({ negotiate: async () => "answer", onEvent })
    track.dispatchEvent(new Event("ended"))
    expect(onEvent).toHaveBeenCalledWith({ type: "error", message: "Microphone capture ended" })
    expect(closePeer).toHaveBeenCalledOnce()
    expect(microphone.stop).toHaveBeenCalledOnce()
  })

  it("starts before negotiation and responds only to the current session's Stop action", async () => {
    const { track, microphone, closePeer } = mockCall()
    const negotiate = vi.fn(async () => "answer")
    const onNativeStop = vi.fn()
    await startRealtimeVoiceCall({ negotiate, onEvent: vi.fn(), onNativeStop })
    expect(microphone.start).toHaveBeenCalledBefore(negotiate)
    const start = microphone.start.mock.lastCall
    const subscription = microphone.addListener.mock.lastCall
    if (!start || !subscription) throw new Error("Expected Android microphone startup")
    const { session } = start[0]
    const listener = subscription[1]
    listener({ session: "old-session" })
    expect(track.stop).not.toHaveBeenCalled()
    listener({ session })
    expect(microphone.stop).toHaveBeenCalledWith({ session })
    expect(closePeer).toHaveBeenCalledOnce()
    expect(track.stop).toHaveBeenCalledOnce()
    expect(onNativeStop).toHaveBeenCalledOnce()
  })

  it("releases capture and the service when negotiation fails", async () => {
    const { track, microphone } = mockCall()
    await expect(
      startRealtimeVoiceCall({
        negotiate: async () => {
          throw new Error("negotiation failed")
        },
        onEvent: vi.fn(),
      }),
    ).rejects.toThrow("negotiation failed")
    expect(track.stop).toHaveBeenCalledOnce()
    expect(microphone.start).toHaveBeenCalledOnce()
    expect(microphone.stop).toHaveBeenCalledWith(microphone.start.mock.lastCall?.[0])
  })
})

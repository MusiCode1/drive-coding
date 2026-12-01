/**
 * voice-streams.test.ts — line framing around the codex voice mapping (slice codex-voice-poc).
 */

import { describe, expect, it, vi } from "vitest"
import { createCodexVoiceStreams } from "./voice-streams.js"

function collect(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve) => {
    let out = ""
    stream.on("data", (c: Buffer) => {
      out += c.toString("utf8")
    })
    stream.on("end", () => resolve(out))
  })
}

describe("createCodexVoiceStreams", () => {
  it("maps whole lines even when a frame arrives split across chunks", async () => {
    const { toAgent } = createCodexVoiceStreams()
    const done = collect(toAgent)
    const line = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "_drive/voice/speak",
      params: { sessionId: "s", text: "hello" },
    })
    toAgent.write(line.slice(0, 20))
    toAgent.write(`${line.slice(20)}\n`)
    toAgent.end()
    expect(JSON.parse((await done).trim()).method).toBe("_codex/realtime/appendSpeech")
  })

  it("passes unrelated frames through byte-for-byte, and rewrites marked ones", async () => {
    const { fromAgent } = createCodexVoiceStreams()
    const done = collect(fromAgent)
    const plain = JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} })
    const speech = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s",
        update: {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "hi" },
          _meta: { codex: { realtime: { kind: "speech", role: "user" } } },
        },
      },
    })
    fromAgent.end(`${plain}\n${speech}`) // last line without a newline is flushed on end
    const lines = (await done).trim().split("\n")
    expect(lines[0]).toBe(plain)
    expect(JSON.parse(lines[1] ?? "").params.update._meta).toEqual({
      "_drive/voice": { kind: "speech", role: "user" },
    })
  })

  it("preserves a UTF-8 character split across buffers", async () => {
    const { fromAgent } = createCodexVoiceStreams()
    const done = collect(fromAgent)
    const frame = Buffer.from(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { label: "שלום" } })}\n`,
    )
    const split = frame.indexOf(Buffer.from("ש")) + 1
    expect(split).toBeGreaterThan(1)
    fromAgent.write(frame.subarray(0, split))
    fromAgent.end(frame.subarray(split))
    expect(await done).toBe(frame.toString("utf8"))
  })
})

function voiceWire() {
  const { toAgent, fromAgent } = createCodexVoiceStreams()
  type Frame = {
    id: string | number
    method?: string
    result?: unknown
    error?: { message: string }
  }
  const upstream: Frame[] = []
  const downstream: Frame[] = []
  toAgent.on("data", (frame) => upstream.push(JSON.parse(String(frame))))
  fromAgent.on("data", (frame) => downstream.push(JSON.parse(String(frame))))
  const send = (id: number, method: string, params: Record<string, unknown> = {}) =>
    toAgent.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method: `_drive/voice/${method}`, params: { sessionId: "s", ...params } })}\n`,
    )
  const reply = (frame: Frame | undefined, result: unknown) => {
    if (!frame) throw new Error("Missing provider request")
    fromAgent.write(`${JSON.stringify({ jsonrpc: "2.0", id: frame.id, result })}\n`)
  }
  const close = () => {
    toAgent.destroy()
    fromAgent.destroy()
  }
  return { send, reply, upstream, downstream, close }
}

describe("Codex voice attempt ownership", () => {
  it("rejects a start that reaches the server after its stop and keeps newer attempts safe", async () => {
    const wire = voiceWire()
    try {
      wire.send(1, "lease", { action: "reserve", attemptId: "old" })
      wire.send(2, "stop", { attemptId: "old" })
      wire.send(3, "lease", { action: "reserve", attemptId: "new" })
      wire.send(4, "start", { sdp: "offer", attemptId: "old" })
      wire.send(5, "stop", { attemptId: "old" })
      wire.send(6, "stop")
      await Promise.resolve()
      expect(wire.upstream).toEqual([])
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 4, error: expect.anything() }),
      )
      wire.send(7, "start", { sdp: "offer", attemptId: "new" })
      expect(wire.upstream).toEqual([expect.objectContaining({ method: "_codex/realtime/start" })])
    } finally {
      wire.close()
    }
  })

  it("keeps ownership through a late provider answer and stops it before reusing the session", async () => {
    const wire = voiceWire()
    try {
      wire.send(1, "lease", { action: "reserve", attemptId: "old" })
      wire.send(2, "start", { sdp: "offer", attemptId: "old" })
      wire.send(3, "stop", { attemptId: "old" })
      wire.send(4, "lease", { action: "reserve", attemptId: "next" })
      await Promise.resolve()
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 4, error: expect.anything() }),
      )
      expect(wire.upstream.map((f) => f.method)).toEqual(["_codex/realtime/start"])
      wire.reply(wire.upstream[0], { sdp: "late" })
      await vi.waitFor(() => expect(wire.upstream[1]?.method).toBe("_codex/realtime/stop"))
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 2, error: expect.anything() }),
      )
      wire.reply(wire.upstream[1], {})
      await vi.waitFor(() =>
        expect(wire.downstream).toContainEqual(expect.objectContaining({ id: 3, result: {} })),
      )
      wire.send(5, "lease", { action: "reserve", attemptId: "next" })
      await Promise.resolve()
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 5, result: { expiresInMs: expect.any(Number) } }),
      )
    } finally {
      wire.close()
    }
  })

  it("ends provider voice when a renderer stops renewing and refuses to resurrect it", async () => {
    vi.useFakeTimers()
    const wire = voiceWire()
    try {
      wire.send(1, "lease", { action: "reserve", attemptId: "old" })
      wire.send(2, "start", { sdp: "offer", attemptId: "old" })
      wire.reply(wire.upstream[0], { sdp: "answer" })
      await vi.advanceTimersByTimeAsync(0)
      wire.send(3, "lease", { action: "renew", attemptId: "old" })
      await Promise.resolve()
      const renewal = wire.downstream.find((f) => f.id === 3)?.result as
        | { expiresInMs: number }
        | undefined
      if (!renewal) throw new Error("Missing lease renewal reply")
      await vi.advanceTimersByTimeAsync(renewal.expiresInMs)
      expect(wire.upstream[1]?.method).toBe("_codex/realtime/stop")
      wire.reply(wire.upstream[1], {})
      await vi.advanceTimersByTimeAsync(0)
      wire.send(4, "lease", { action: "renew", attemptId: "old" })
      await Promise.resolve()
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 4, error: expect.anything() }),
      )
    } finally {
      wire.close()
      vi.useRealTimers()
    }
  })

  it("retries a silent Stop without releasing the thread while an older Stop is outstanding", async () => {
    vi.useFakeTimers()
    const wire = voiceWire()
    try {
      wire.send(1, "lease", { action: "reserve", attemptId: "old" })
      wire.send(2, "start", { sdp: "offer", attemptId: "old" })
      wire.reply(wire.upstream[0], { sdp: "answer" })
      await vi.advanceTimersByTimeAsync(0)
      wire.send(3, "stop", { attemptId: "old" })
      await vi.advanceTimersByTimeAsync(12_000)
      expect(wire.upstream.slice(1).map((frame) => frame.method)).toEqual([
        "_codex/realtime/stop",
        "_codex/realtime/stop",
      ])
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 3, error: expect.anything() }),
      )
      await vi.advanceTimersByTimeAsync(60_000)
      expect(wire.upstream.slice(1).map((frame) => frame.method)).toEqual([
        "_codex/realtime/stop",
        "_codex/realtime/stop",
        "_codex/realtime/stop",
      ])
      wire.reply(wire.upstream[3], {})
      await vi.advanceTimersByTimeAsync(0)
      wire.send(4, "lease", { action: "reserve", attemptId: "new" })
      await Promise.resolve()
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 4, error: expect.anything() }),
      )
      wire.reply(wire.upstream[1], {})
      wire.reply(wire.upstream[2], {})
      await vi.advanceTimersByTimeAsync(0)
      wire.send(5, "lease", { action: "reserve", attemptId: "new" })
      await Promise.resolve()
      expect(wire.downstream).toContainEqual(
        expect.objectContaining({ id: 5, result: expect.anything() }),
      )
    } finally {
      wire.close()
      vi.useRealTimers()
    }
  })

  it("sends definitive Stop after a late Start even with the earlier safeguard still unacknowledged", async () => {
    vi.useFakeTimers()
    const wire = voiceWire()
    try {
      wire.send(1, "lease", { action: "reserve", attemptId: "old" })
      wire.send(2, "start", { sdp: "offer", attemptId: "old" })
      wire.send(3, "stop", { attemptId: "old" })
      await vi.advanceTimersByTimeAsync(8_000)
      expect(wire.upstream[1]?.method).toBe("_codex/realtime/stop")
      wire.reply(wire.upstream[0], { sdp: "late" })
      await vi.advanceTimersByTimeAsync(0)
      expect(wire.upstream[2]?.method).toBe("_codex/realtime/stop")
      wire.reply(wire.upstream[2], {})
      await vi.advanceTimersByTimeAsync(0)
      expect(wire.downstream).toContainEqual(expect.objectContaining({ id: 3, result: {} }))
      wire.reply(wire.upstream[1], {})
      await vi.advanceTimersByTimeAsync(0)
    } finally {
      wire.close()
      vi.useRealTimers()
    }
  })
})

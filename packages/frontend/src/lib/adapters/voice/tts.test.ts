/**
 * tts.test.ts — TDD עבור Commit 2: withTimeout ב-elevenLabsTts.synthesize.
 *
 * הנקודה הקריטית: withTimeout עוטף רק את ה-fetch (connect/headers).
 * ה-stream (response.body) מוחזר **אחרי** שה-withTimeout resolve — לא נקטע.
 *
 * גישת הטסטים:
 *  - withTimeout מוcked (כמו transcribe.test.ts).
 *  - בודקים: stream מוחזר, timeout דוחה, streaming-safety (body מוחזר מחוץ ל-withTimeout).
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@drive-coding/core/async/with-timeout", () => ({
  withTimeout: vi.fn(),
}))

vi.mock("$lib/util/be-url", () => ({
  beUrl: vi.fn((path: string) => `http://localhost:4000${path}`),
  beWsUrl: vi.fn(),
  setBeUrlBase: vi.fn(),
}))

import { withTimeout } from "@drive-coding/core/async/with-timeout"
import { elevenLabsTts } from "./tts"

const mockWithTimeout = withTimeout as ReturnType<typeof vi.fn>

const passthroughWithTimeout = async (fn: (signal: AbortSignal) => Promise<unknown>) =>
  fn(new AbortController().signal)

beforeEach(() => {
  vi.resetAllMocks()
})

describe("elevenLabsTts.synthesize", () => {
  it("happy path — מחזיר ReadableStream מה-response.body", async () => {
    // יצירת stream מדומה
    const fakeStream = new ReadableStream()
    const fakeResponse = {
      ok: true,
      body: fakeStream,
      text: async () => "",
    }
    // withTimeout מחזיר את ה-response (לא את ה-stream עצמו — זהו הדפוס הקריטי)
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(fakeResponse))

    const result = await elevenLabsTts.synthesize({
      text: "שלום עולם",
      voiceId: "voice-1",
    })

    expect(result).toBe(fakeStream)
    expect(mockWithTimeout).toHaveBeenCalledWith(
      expect.any(Function),
      10000,
      expect.objectContaining({ label: "tts-connect" }),
    )
  })

  it("streaming safety: withTimeout מקבל את ה-fetch (לא את response.body)", async () => {
    // בדיקה שה-withTimeout עוטף **רק** את ה-fetch — ה-stream מוחזר אחריו
    const fakeStream = new ReadableStream()
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, body: fakeStream }))

    const result = await elevenLabsTts.synthesize({ text: "test", voiceId: "v1" })

    // ה-withTimeout קיבל פונקציה (ה-fetch) — לא את ה-stream ישירות
    const [fn, ms] = mockWithTimeout.mock.calls[0] as [unknown, number]
    expect(typeof fn).toBe("function") // fn = (s) => fetch(...)
    expect(ms).toBe(10000)
    // התוצאה היא ה-stream — מחוץ לscope של withTimeout
    expect(result).toBe(fakeStream)
  })

  it("signal חיצוני מועבר ל-withTimeout", async () => {
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    const fakeStream = new ReadableStream()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, body: fakeStream }))

    const ac = new AbortController()
    await elevenLabsTts.synthesize({ text: "test", voiceId: "v1", signal: ac.signal })

    expect(mockWithTimeout).toHaveBeenCalledWith(
      expect.any(Function),
      10000,
      expect.objectContaining({ signal: ac.signal }),
    )
  })

  it("timeout — withTimeout זורק → synthesize זורק", async () => {
    mockWithTimeout.mockRejectedValue(new Error("tts-connect timeout 10000ms"))

    await expect(elevenLabsTts.synthesize({ text: "שלום", voiceId: "v1" })).rejects.toThrow(
      "tts-connect timeout 10000ms",
    )
  })

  it("שגיאת HTTP — response.ok=false → זורק TTS failed", async () => {
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => "rate limited",
      }),
    )

    await expect(elevenLabsTts.synthesize({ text: "שלום", voiceId: "v1" })).rejects.toThrow(
      "TTS failed: 429 rate limited",
    )
  })

  it("response.body=null → זורק 'no body'", async () => {
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, body: null }))

    await expect(elevenLabsTts.synthesize({ text: "שלום", voiceId: "v1" })).rejects.toThrow(
      "TTS: no body in response",
    )
  })
})

describe("ElevenLabs request progress", () => {
  function openAudioStream(source?: string) {
    let audio!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        audio = controller
      },
    })
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response(body, { headers: source ? { "x-cache": source } : {} })),
    )
    return audio
  }

  it.each([
    ["miss", "complete"],
    ["hit", "cached"],
  ])(
    "reports sending, first non-empty audio, and the terminal status for %s",
    async (source, completion) => {
      const audio = openAudioStream(source)
      const onProgress = vi.fn()
      const stream = await elevenLabsTts.synthesize({ text: "test", voiceId: "v1", onProgress })
      const reader = stream.getReader()
      expect(onProgress.mock.calls).toEqual([["sent"]])

      audio.enqueue(new Uint8Array())
      expect((await reader.read()).value).toEqual(new Uint8Array())
      expect(onProgress.mock.calls).toEqual([["sent"]])

      audio.enqueue(Uint8Array.of(1, 2))
      expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2))
      expect(onProgress.mock.calls).toEqual([["sent"], ["receiving"]])

      audio.close()
      expect((await reader.read()).done).toBe(true)
      expect(onProgress.mock.calls).toEqual([["sent"], ["receiving"], [completion]])
    },
  )

  it("returns the original response body when observation is off", async () => {
    const body = new ReadableStream<Uint8Array>()
    const response = new Response(body)
    mockWithTimeout.mockImplementation(passthroughWithTimeout)
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response))
    expect(await elevenLabsTts.synthesize({ text: "test", voiceId: "v1" })).toBe(response.body)
    expect(body.locked).toBe(false)
  })

  it("delivers the stream even if a progress listener throws", async () => {
    const audio = openAudioStream()
    const onProgress = vi.fn(() => {
      throw new Error("broken progress listener")
    })
    const reader = (
      await elevenLabsTts.synthesize({ text: "test", voiceId: "v1", onProgress })
    ).getReader()
    audio.enqueue(Uint8Array.of(1))
    audio.close()
    expect((await reader.read()).value).toEqual(Uint8Array.of(1))
    expect((await reader.read()).done).toBe(true)
    expect(onProgress.mock.calls).toEqual([["sent"], ["receiving"], ["complete"]])
  })

  it("reports a mid-stream failure without converting it to completion", async () => {
    const audio = openAudioStream()
    const onProgress = vi.fn()
    const reader = (
      await elevenLabsTts.synthesize({ text: "test", voiceId: "v1", onProgress })
    ).getReader()
    audio.enqueue(Uint8Array.of(1))
    await reader.read()
    audio.error(new Error("disconnected"))
    await expect(reader.read()).rejects.toThrow("disconnected")
    expect(onProgress.mock.calls).toEqual([["sent"], ["receiving"], ["failed"]])
  })

  it("reports cancellation while a read is pending without overwriting it", async () => {
    openAudioStream()
    const onProgress = vi.fn()
    const reader = (
      await elevenLabsTts.synthesize({ text: "test", voiceId: "v1", onProgress })
    ).getReader()
    const read = reader.read()
    await Promise.resolve()
    await reader.cancel()
    expect((await read).done).toBe(true)
    expect(onProgress.mock.calls).toEqual([["sent"], ["cancelled"]])
  })

  it("reports an empty response as failed", async () => {
    const audio = openAudioStream()
    const onProgress = vi.fn()
    const stream = await elevenLabsTts.synthesize({ text: "test", voiceId: "v1", onProgress })
    audio.close()
    expect((await stream.getReader().read()).done).toBe(true)
    expect(onProgress.mock.calls).toEqual([["sent"], ["failed"]])
  })
})

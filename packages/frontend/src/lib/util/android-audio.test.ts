import { afterEach, describe, expect, it, vi } from "vitest"
import { androidMicrophone, captureAudio } from "./android-audio.js"

const productUa = "Mozilla/5.0 DriveCodingAndroid/1"

describe("Android product microphone", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("fails closed without an origin-scoped port, even when the probe plugin exists", async () => {
    const getUserMedia = vi.fn()
    vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
    vi.stubGlobal("window", {
      Capacitor: { getPlatform: () => "android", Plugins: { ProbeMicrophone: {} } },
    })
    await expect(captureAudio({ audio: true })).rejects.toThrow("Update Android System WebView")
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it("requires the Android HTML policy before sending a prepare message", async () => {
    vi.stubGlobal("document", { querySelector: () => ({}) })
    const port: {
      onmessage?: (event: { data: string }) => void
      postMessage: (json: string) => void
    } = {
      postMessage: vi.fn((json: string) => {
        port.onmessage?.({ data: JSON.stringify({ id: JSON.parse(json).id, ok: true }) })
      }),
    }
    const getUserMedia = vi.fn()
    const fetch = vi.fn(
      async () =>
        new Response(null, {
          headers: { "X-Drive-Coding-Android-Profile": "1" },
        }),
    )
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
    vi.stubGlobal("window", {
      DriveCodingMicrophone: port,
      location: { href: "https://app.example.test/chat" },
    })
    await expect(captureAudio({ audio: true })).rejects.toThrow("Android web profile")
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('"action":"stop"'),
    )
    expect(fetch).toHaveBeenCalledWith(
      "https://app.example.test/chat",
      expect.objectContaining({ method: "HEAD", mode: "same-origin" }),
    )
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it("resolves product RPCs and routes a Stop event without resolving another request", async () => {
    type Message = { id: string; action: string; session: string }
    const port: {
      onmessage?: (event: { data: string }) => void
      postMessage: (json: string) => void
    } = {
      postMessage(json) {
        sent.push(JSON.parse(json) as Message)
      },
    }
    const sent: Message[] = []
    vi.stubGlobal("navigator", { userAgent: productUa })
    vi.stubGlobal("window", { DriveCodingMicrophone: port })
    const microphone = androidMicrophone()
    if (!microphone) throw new Error("No product microphone")
    const onStop = vi.fn()
    const subscription = await microphone.addListener("stopRequested", onStop)
    const start = microphone.start({ session: "current" })
    expect(sent[0]).toMatchObject({ action: "start", session: "current" })
    port.onmessage?.({ data: JSON.stringify({ event: "stopRequested", session: "current" }) })
    expect(onStop).toHaveBeenCalledWith({ session: "current" })
    port.onmessage?.({ data: JSON.stringify({ id: sent[0]?.id, ok: true }) })
    await expect(start).resolves.toBeUndefined()
    await subscription.remove()
    port.onmessage?.({ data: JSON.stringify({ event: "stopRequested", session: "older" }) })
    expect(onStop).toHaveBeenCalledOnce()
  })

  it("does not arm Android capture when the HTML profile check returns after Stop", async () => {
    vi.stubGlobal("document", { querySelector: () => ({}) })
    const policy = Promise.withResolvers<Response>()
    const postMessage = vi.fn()
    vi.stubGlobal(
      "fetch",
      vi.fn(() => policy.promise),
    )
    vi.stubGlobal("navigator", { userAgent: productUa })
    vi.stubGlobal("window", {
      DriveCodingMicrophone: { postMessage },
      location: { href: "https://app.example.test/chat" },
    })
    const controller = new AbortController()
    const preparing = androidMicrophone()?.prepare?.({ session: "cancelled" }, controller.signal)
    controller.abort()
    policy.resolve(
      new Response(null, {
        headers: {
          "X-Drive-Coding-Android-Profile": "1",
          "Content-Security-Policy": "frame-src 'none'",
        },
      }),
    )
    await expect(preparing).rejects.toMatchObject({ name: "AbortError" })
    expect(postMessage).not.toHaveBeenCalled()
  })

  it("rejects microphone preparation if a service worker returned an unprofiled document", async () => {
    const fetch = vi.fn()
    const postMessage = vi.fn()
    vi.stubGlobal("document", { querySelector: () => null })
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: productUa })
    vi.stubGlobal("window", { DriveCodingMicrophone: { postMessage } })
    await expect(androidMicrophone()?.prepare?.({ session: "stale" })).rejects.toThrow(
      "no isolated Android microphone profile",
    )
    expect(fetch).not.toHaveBeenCalled()
    expect(postMessage).not.toHaveBeenCalled()
  })
})

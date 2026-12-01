import { afterEach, describe, expect, it, vi } from "vitest"
import { MicFrames } from "../engines/mic-frames.js"
import { androidMicrophone, captureAudio } from "./android-audio.js"

const productUa = "Mozilla/5.0 DriveCodingAndroid/1"
const productPolicy =
  "frame-src 'none'; child-src 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src 'self' blob:"

function stubProfile(
  port: { postMessage(message: string): void },
  { revision = "2", content = productPolicy } = {},
): void {
  const productWindow = {
    DriveCodingMicrophone: port,
    length: 0,
    location: { href: "https://app.example.test/chat" },
  }
  vi.stubGlobal("window", Object.assign(productWindow, { top: productWindow }))
  vi.stubGlobal("document", {
    head: {
      firstElementChild: {
        matches: (selector: string) =>
          selector ===
          `meta[http-equiv="Content-Security-Policy"][data-drive-coding-android-profile="${revision}"]`,
        getAttribute: () => content,
      },
    },
    querySelector: () => ({}),
  })
}

function profileHead(revision = "2"): Response {
  return new Response(null, {
    headers: {
      "X-Drive-Coding-Android-Profile": revision,
      "Content-Security-Policy": `${productPolicy}; frame-ancestors 'none'`,
    },
  })
}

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
          headers: { "X-Drive-Coding-Android-Profile": "2" },
        }),
    )
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
    stubProfile(port)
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
    const policy = Promise.withResolvers<Response>()
    const postMessage = vi.fn()
    vi.stubGlobal(
      "fetch",
      vi.fn(() => policy.promise),
    )
    vi.stubGlobal("navigator", { userAgent: productUa })
    stubProfile({ postMessage })
    const controller = new AbortController()
    const preparing = androidMicrophone()?.prepare?.({ session: "cancelled" }, controller.signal)
    controller.abort()
    policy.resolve(profileHead())
    await expect(preparing).rejects.toMatchObject({ name: "AbortError" })
    expect(postMessage).not.toHaveBeenCalled()
  })

  it.each([null, "selected-mic"])(
    "does not ask for Android PCM capture after Stop during HEAD (%s)",
    async (deviceId) => {
      const policy = Promise.withResolvers<Response>()
      const fetch = vi.fn(() => policy.promise)
      const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }))
      const port = {
        onmessage: undefined as ((event: { data: string }) => void) | undefined,
        postMessage: vi.fn((data: string) => {
          port.onmessage?.({ data: JSON.stringify({ id: JSON.parse(data).id, ok: true }) })
        }),
      }
      vi.stubGlobal("fetch", fetch)
      vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
      stubProfile(port)
      const mic = new MicFrames()
      const starting = mic.start(deviceId)
      const cancelled = expect(starting).rejects.toMatchObject({ name: "AbortError" })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
      await mic.stop()
      policy.resolve(profileHead())
      await cancelled
      expect(port.postMessage).not.toHaveBeenCalled()
      expect(getUserMedia).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledOnce()
    },
  )

  it("sends Stop for the pending PCM prepare before its Android ACK arrives", async () => {
    type Request = { action: string; id: string; session: string }
    const prepare = Promise.withResolvers<Request>()
    const sent: Request[] = []
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }))
    const port = {
      onmessage: undefined as ((event: { data: string }) => void) | undefined,
      reply(id: string) {
        this.onmessage?.({ data: JSON.stringify({ id, ok: true }) })
      },
      postMessage(data: string) {
        const request = JSON.parse(data) as Request
        sent.push(request)
        if (request.action === "prepare") prepare.resolve(request)
        if (request.action === "stop") this.reply(request.id)
      },
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => profileHead()),
    )
    vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
    stubProfile(port)
    const mic = new MicFrames()
    const starting = mic.start()
    const cancelled = expect(starting).rejects.toMatchObject({ name: "AbortError" })
    const pending = await prepare.promise
    await mic.stop()
    const issuedBeforeAck = sent.slice()
    port.reply(pending.id)
    await cancelled
    expect(issuedBeforeAck).toMatchObject([
      { action: "prepare", session: pending.session },
      { action: "stop", session: pending.session },
    ])
    expect(sent).toHaveLength(2)
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it("releases the Android permit immediately while PCM getUserMedia is pending", async () => {
    const stopTrack = vi.fn()
    const media = Promise.withResolvers<{ getTracks(): Array<{ stop(): void }> }>()
    const getUserMedia = vi.fn(() => media.promise)
    const port = {
      onmessage: undefined as ((event: { data: string }) => void) | undefined,
      postMessage: vi.fn((data: string) => {
        port.onmessage?.({ data: JSON.stringify({ id: JSON.parse(data).id, ok: true }) })
      }),
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => profileHead()),
    )
    vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
    stubProfile(port)
    const mic = new MicFrames()
    const starting = mic.start()
    const cancelled = expect(starting).rejects.toMatchObject({ name: "AbortError" })
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce())
    await mic.stop()
    const issuedBeforeMedia = port.postMessage.mock.calls.slice()
    media.resolve({ getTracks: () => [{ stop: stopTrack }] })
    await cancelled
    expect(issuedBeforeMedia).toHaveLength(2)
    expect(issuedBeforeMedia[1]?.[0]).toContain('"action":"stop"')
    expect(port.postMessage).toHaveBeenCalledTimes(2)
    expect(stopTrack).toHaveBeenCalledOnce()
  })

  it.each([
    { revision: "1" },
    { content: "" },
    { content: productPolicy.replace("frame-src 'none'", "frame-src 'self'") },
  ])("rejects a stale or weakened document profile: %j", async (documentProfile) => {
    const fetch = vi.fn(async () => profileHead())
    const postMessage = vi.fn()
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: productUa })
    stubProfile({ postMessage }, documentProfile)

    await expect(androidMicrophone()?.prepare?.({ session: "stale" })).rejects.toThrow(
      "no isolated Android microphone profile",
    )
    expect(fetch).not.toHaveBeenCalled()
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

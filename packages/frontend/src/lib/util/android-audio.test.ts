import { afterEach, describe, expect, it, vi } from "vitest"
import { MicFrames } from "../engines/mic-frames.js"
import { androidMicrophone, captureAudio } from "./android-audio.js"

const productUa = "Mozilla/5.0 DriveCodingAndroid/1"
const productContract = "drive-coding.android.microphone/1"
const productPolicy =
  "frame-src 'none'; child-src 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src 'self' blob:"

function nativeMessage(fields: Record<string, unknown>): string {
  return JSON.stringify({ contract: productContract, ...fields })
}

function stubProfile(
  port: { postMessage(message: string): void },
  { revision = "3", content = productPolicy, frameCount = 0, topLevel = true, early = true } = {},
): void {
  const productWindow = {
    DriveCodingMicrophone: port,
    length: frameCount,
  }
  vi.stubGlobal("window", Object.assign(productWindow, { top: topLevel ? productWindow : {} }))
  vi.stubGlobal("document", {
    head: {
      firstElementChild: {
        matches: (selector: string) =>
          early &&
          selector ===
            `meta[http-equiv="Content-Security-Policy"][data-drive-coding-android-profile="${revision}"]`,
        getAttribute: () => content,
      },
    },
    querySelector: () => ({}),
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

  it.each(["DriveCodingAndroid", "DriveCodingAndroid/999"])(
    "fails closed for an incompatible Android shell advertisement %s",
    async (shell) => {
      const getUserMedia = vi.fn()
      const postMessage = vi.fn()
      vi.stubGlobal("navigator", {
        userAgent: `Mozilla/5.0 ${shell}`,
        mediaDevices: { getUserMedia },
      })
      stubProfile({ postMessage })
      expect(() => androidMicrophone()).toThrow("Update the drive-coding Android app")
      await expect(captureAudio({ audio: true })).rejects.toThrow(
        "Update the drive-coding Android app",
      )
      expect(postMessage).not.toHaveBeenCalled()
      expect(getUserMedia).not.toHaveBeenCalled()
    },
  )

  it.each([undefined, "drive-coding.android.microphone/999"])(
    "rejects an incompatible native prepare ACK (%s) before browser capture",
    async (contract) => {
      const getUserMedia = vi.fn()
      const port = {
        onmessage: undefined as ((event: { data: string }) => void) | undefined,
        postMessage: vi.fn((data: string) => {
          const { id, action } = JSON.parse(data)
          const reply =
            action === "stop"
              ? nativeMessage({ id, ok: true })
              : JSON.stringify({ id, ok: true, contract })
          port.onmessage?.({ data: reply })
        }),
      }
      vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
      stubProfile(port)
      await expect(captureAudio({ audio: true })).rejects.toThrow("incompatible microphone bridge")
      expect(getUserMedia).not.toHaveBeenCalled()
      expect(port.postMessage.mock.calls.map(([json]) => JSON.parse(json))).toMatchObject([
        { contract: productContract, action: "prepare" },
        { contract: productContract, action: "stop" },
      ])
    },
  )

  it("leaves browser capture and the local Capacitor probe on their existing paths", async () => {
    const stream = { getTracks: () => [] }
    const getUserMedia = vi.fn(async () => stream)
    const probe = { prepare: vi.fn(), start: vi.fn(), stop: vi.fn(), addListener: vi.fn() }
    const fetch = vi.fn()
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0", mediaDevices: { getUserMedia } })
    vi.stubGlobal("fetch", fetch)
    const postMessage = vi.fn()
    stubProfile({ postMessage })
    expect(androidMicrophone()).toBeUndefined()
    await expect(captureAudio({ audio: true })).resolves.toBe(stream)
    expect(postMessage).not.toHaveBeenCalled()

    vi.stubGlobal("window", {
      Capacitor: { getPlatform: () => "android", Plugins: { ProbeMicrophone: probe } },
    })
    expect(androidMicrophone()).toBe(probe)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("permits two legitimate starts in the same document without a HEAD request", async () => {
    const port: {
      onmessage?: (event: { data: string }) => void
      postMessage: (json: string) => void
    } = {
      postMessage: vi.fn((json: string) => {
        port.onmessage?.({ data: nativeMessage({ id: JSON.parse(json).id, ok: true }) })
      }),
    }
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: productUa })
    stubProfile(port)
    const microphone = androidMicrophone()
    if (!microphone?.prepare) throw new Error("Missing Android product microphone")
    for (const session of ["first", "second"]) {
      await microphone.prepare({ session })
      await microphone.start({ session })
      await microphone.stop({ session })
    }
    expect(vi.mocked(port.postMessage).mock.calls.map(([json]) => JSON.parse(json))).toMatchObject(
      ["first", "second"].flatMap((session) =>
        ["prepare", "start", "stop"].map((action) => ({
          contract: productContract,
          session,
          action,
        })),
      ),
    )
    expect(fetch).not.toHaveBeenCalled()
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
    stubProfile(port)
    const microphone = androidMicrophone()
    if (!microphone) throw new Error("No product microphone")
    const onStop = vi.fn()
    const subscription = await microphone.addListener("stopRequested", onStop)
    const start = microphone.start({ session: "current" })
    expect(sent[0]).toMatchObject({ action: "start", session: "current" })
    port.onmessage?.({ data: JSON.stringify({ event: "stopRequested", session: "current" }) })
    expect(onStop).not.toHaveBeenCalled()
    port.onmessage?.({ data: nativeMessage({ event: "stopRequested", session: "current" }) })
    expect(onStop).toHaveBeenCalledWith({ session: "current" })
    port.onmessage?.({ data: nativeMessage({ id: sent[0]?.id, ok: true }) })
    await expect(start).resolves.toBeUndefined()
    await subscription.remove()
    port.onmessage?.({ data: nativeMessage({ event: "stopRequested", session: "older" }) })
    expect(onStop).toHaveBeenCalledOnce()
  })

  it("does not arm Android capture when it has already been stopped", async () => {
    const postMessage = vi.fn()
    vi.stubGlobal("navigator", { userAgent: productUa })
    stubProfile({ postMessage })
    const controller = new AbortController()
    controller.abort()
    const preparing = androidMicrophone()?.prepare?.({ session: "cancelled" }, controller.signal)
    await expect(preparing).rejects.toMatchObject({ name: "AbortError" })
    expect(postMessage).not.toHaveBeenCalled()
  })

  it.each([null, "selected-mic"])(
    "sends Stop before the Android PCM prepare ACK (%s)",
    async (deviceId) => {
      type Request = { action: string; id: string; session: string }
      const prepare = Promise.withResolvers<Request>()
      const sent: Request[] = []
      const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }))
      const port = {
        onmessage: undefined as ((event: { data: string }) => void) | undefined,
        reply(id: string) {
          this.onmessage?.({ data: nativeMessage({ id, ok: true }) })
        },
        postMessage(data: string) {
          const request = JSON.parse(data) as Request
          sent.push(request)
          if (request.action === "prepare") prepare.resolve(request)
          if (request.action === "stop") this.reply(request.id)
        },
      }
      vi.stubGlobal("navigator", { userAgent: productUa, mediaDevices: { getUserMedia } })
      stubProfile(port)
      const mic = new MicFrames()
      const starting = mic.start(deviceId)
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
    },
  )

  it("releases the Android permit immediately while PCM getUserMedia is pending", async () => {
    const stopTrack = vi.fn()
    const media = Promise.withResolvers<{ getTracks(): Array<{ stop(): void }> }>()
    const getUserMedia = vi.fn(() => media.promise)
    const port = {
      onmessage: undefined as ((event: { data: string }) => void) | undefined,
      postMessage: vi.fn((data: string) => {
        port.onmessage?.({ data: nativeMessage({ id: JSON.parse(data).id, ok: true }) })
      }),
    }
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
    { revision: "2" },
    { content: "" },
    { content: productPolicy.replace("frame-src 'none'", "frame-src 'self'") },
    { early: false },
    { topLevel: false },
    { frameCount: 1 },
  ])("rejects a stale or weakened document profile: %j", async (documentProfile) => {
    const fetch = vi.fn(
      async () =>
        new Response(null, {
          headers: {
            "X-Drive-Coding-Android-Profile": "3",
            "Content-Security-Policy": `${productPolicy}; frame-ancestors 'none'`,
          },
        }),
    )
    const postMessage = vi.fn()
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("navigator", { userAgent: productUa })
    stubProfile({ postMessage }, documentProfile)

    await expect(androidMicrophone()?.prepare?.({ session: "stale" })).rejects.toThrow(
      "no isolated Android microphone profile",
    )
    await expect(androidMicrophone()?.start({ session: "stale" })).rejects.toThrow(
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

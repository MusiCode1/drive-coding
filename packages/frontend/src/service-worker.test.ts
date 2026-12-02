import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("$service-worker", () => ({ version: "candidate" }))

type WorkerEvent = Pick<ExtendableEvent, "waitUntil"> &
  Partial<Pick<FetchEvent, "request" | "preloadResponse" | "respondWith">>

const listeners = new Map<string, (event: WorkerEvent) => void>()
const enable = vi.fn<() => Promise<void>>()
const claim = vi.fn<() => Promise<void>>()
const online = vi.fn<typeof fetch>()
const offline = new Response("offline")
const removeCache = vi.fn()
const addOffline = vi.fn()
const matchOffline = vi.fn()
const openCache = vi.fn()

function lifecycle(name: "install" | "activate"): Promise<unknown> {
  const waitUntil = vi.fn()
  listeners.get(name)?.({ waitUntil })
  expect(waitUntil).toHaveBeenCalledOnce()
  return waitUntil.mock.calls[0]?.[0]
}

function navigate(preloadResponse: Promise<Response | undefined>): Promise<Response> {
  const respondWith = vi.fn()
  // Request() cannot construct a navigation-mode request in the test runtime.
  const request = { method: "GET", mode: "navigate" } as Request
  listeners.get("fetch")?.({ waitUntil: vi.fn(), request, preloadResponse, respondWith })
  expect(respondWith).toHaveBeenCalledOnce()
  return respondWith.mock.calls[0]?.[0]
}

describe("service worker navigation", () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.resetAllMocks()
    listeners.clear()
    enable.mockResolvedValue(undefined)
    claim.mockResolvedValue(undefined)
    matchOffline.mockResolvedValue(offline)
    openCache.mockResolvedValue({ add: addOffline, match: matchOffline })
    vi.stubGlobal("self", {
      addEventListener: (name: string, handler: (event: WorkerEvent) => void) =>
        listeners.set(name, handler),
      skipWaiting: vi.fn(),
      registration: { navigationPreload: { enable } },
      clients: { claim },
    })
    vi.stubGlobal("caches", {
      keys: vi.fn().mockResolvedValue(["offline-previous", "offline-candidate", "unrelated"]),
      delete: removeCache,
      open: openCache,
    })
    vi.stubGlobal("fetch", online)
    // In the browser this relative URL is resolved against the worker origin.
    const NativeRequest = Request
    vi.stubGlobal(
      "Request",
      class extends NativeRequest {
        constructor(input: string, init?: RequestInit) {
          super(new URL(input, "https://example.test/"), init)
        }
      },
    )
    await import("./service-worker")
  })

  afterEach(() => vi.unstubAllGlobals())

  it("enables preloading before taking over from the previous worker", async () => {
    await lifecycle("install")
    await lifecycle("activate")

    expect(addOffline).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://example.test/offline.html" }),
    )
    expect(removeCache).toHaveBeenCalledExactlyOnceWith("offline-previous")
    expect(enable).toHaveBeenCalledBefore(claim)
  })

  it("uses the preloaded Android document on reopening, preserving its profile", async () => {
    const protectedDocument = new Response("app", {
      headers: { "X-Drive-Coding-Android-Profile": "3" },
    })

    await expect(navigate(Promise.resolve(protectedDocument))).resolves.toBe(protectedDocument)
    expect(online).not.toHaveBeenCalled()
  })

  it("still claims clients and fetches normally if preload cannot be enabled", async () => {
    enable.mockRejectedValue(new Error("preload unavailable"))
    await lifecycle("activate")
    expect(claim).toHaveBeenCalledOnce()
    const document = new Response("app")
    online.mockResolvedValue(document)

    await expect(navigate(Promise.resolve(undefined))).resolves.toBe(document)
    expect(online).toHaveBeenCalledOnce()
  })

  it("serves the offline page when the preload fails", async () => {
    await expect(navigate(Promise.reject(new TypeError("disconnected")))).resolves.toBe(offline)
    expect(openCache).toHaveBeenCalledWith("offline-candidate")
    expect(matchOffline).toHaveBeenCalledWith("/offline.html")
    expect(online).not.toHaveBeenCalled()
  })
})

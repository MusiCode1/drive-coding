import { observePlaybackRequest } from "@drive-coding/voice-kit/playback-request-observation"
import { TtsRequestQueue } from "@drive-coding/voice-kit/tts-request-queue"
// @vitest-environment jsdom
import { flushSync, mount, unmount } from "svelte"
import { afterEach, expect, test, vi } from "vitest"
import { ttsRequestRuntime } from "$lib/adapters/voice/tts-request-runtime"
import PlaybackSegmentsOverlay from "./PlaybackSegmentsOverlay.svelte"

const settings = $state({ showPlaybackSegments: false })
const playlist = $state({
  ttsRequests: new TtsRequestQueue(() => undefined, ttsRequestRuntime),
  items: [
    { segmentId: "one", state: "playing" },
    { segmentId: "two", state: "reserved" },
  ],
  currentSegmentId: "one",
  cursor: 0,
  transport: "playing",
})

vi.mock("$lib/context", () => ({
  getSettings: () => settings,
  getAudioPlaylist: () => playlist,
  getI18n: () => ({ t: (key: string) => key }),
}))

let app: ReturnType<typeof mount> | undefined
afterEach(async () => {
  if (app) await unmount(app)
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

test("only the visible overlay listens and the compact status distinguishes playback from preparation", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  const setItem = vi.fn()
  vi.stubGlobal("localStorage", { getItem: () => null, setItem })
  app = mount(PlaybackSegmentsOverlay, { target: document.body })
  flushSync()
  expect(document.querySelector("section")).toBeNull()
  expect(observePlaybackRequest(playlist.ttsRequests, "one")).toBeUndefined()

  flushSync(() => {
    settings.showPlaybackSegments = true
  })
  const playing = observePlaybackRequest(playlist.ttsRequests, "one", "Current text")
  const preparing = observePlaybackRequest(playlist.ttsRequests, "two", "Next text")
  flushSync(() => {
    playing?.("complete")
    preparing?.("receiving")
  })
  expect(document.querySelector('[role="status"]')?.textContent).toContain(
    "playbackSegments.playing",
  )
  expect(document.querySelector('[role="status"]')?.textContent).toContain(
    "playbackSegments.status.receiving",
  )
  expect(document.querySelector("ol")).toBeNull()

  const toggle = document.querySelector<HTMLButtonElement>("[aria-expanded]")
  expect(toggle?.getAttribute("aria-expanded")).toBe("false")
  flushSync(() => toggle?.click())
  expect(toggle?.getAttribute("aria-expanded")).toBe("true")
  expect(document.querySelector('[aria-current="true"]')?.textContent).toContain("Current text")
  expect(document.querySelector("ol")?.textContent).toContain("Next text")

  const corner = document.querySelector("select")
  expect(corner).not.toBeNull()
  flushSync(() => {
    if (!corner) throw new Error("Missing corner selector")
    corner.value = "bottom-left"
    corner.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(setItem).toHaveBeenCalledWith("drive-coding.playback-segments.position", "bottom-left")

  flushSync(() =>
    toggle?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  expect(toggle?.getAttribute("aria-expanded")).toBe("false")
  expect(document.activeElement).toBe(toggle)

  flushSync(() => {
    settings.showPlaybackSegments = false
  })
  expect(document.querySelector("section")).toBeNull()
  expect(observePlaybackRequest(playlist.ttsRequests, "two")).toBeUndefined()
})

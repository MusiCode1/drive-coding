import { classifyTtsFailure as classify } from "../../src/tts-request-failure"
import {
  type PlaybackRequestWindow,
  type TtsRequestPorts,
  TtsRequestQueue,
} from "../../src/tts-request-queue"

export function classifyTtsFailure(
  error: unknown,
  status?: number,
  retryAfter?: string | null,
  now = Date.now(),
) {
  return classify(error, status, retryAfter, now, {
    parseHttpDate: Date.parse,
    pacificMidnightAfter: () => Date.UTC(2026, 2, 8, 8),
  })
}

export const requestPorts: TtsRequestPorts = {
  now: () => Date.now(),
  schedule(callback, delayMs) {
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  },
  createController: () => new AbortController(),
  playbackChanged: () => new DOMException("Playback changed", "AbortError"),
  classifyFailure: classifyTtsFailure,
}

export const createRequestQueue = (playbackWindow: () => PlaybackRequestWindow | undefined) =>
  new TtsRequestQueue(playbackWindow, requestPorts)

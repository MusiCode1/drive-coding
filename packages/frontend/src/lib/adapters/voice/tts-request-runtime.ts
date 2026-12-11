import {
  classifyTtsFailure as classify,
  type TtsRequestFailure,
} from "@drive-coding/voice-kit/tts-request-failure"
import type { TtsRequestPorts } from "@drive-coding/voice-kit/tts-request-queue"

const pacificDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "numeric",
  day: "numeric",
})
const pacificHour = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "numeric",
  hourCycle: "h23",
})

function pacificMidnightAfter(now: number): number {
  const [month, day, year] = pacificDate.format(now).split("/").map(Number)
  // Gemini RPD resets at midnight Pacific: 07:00 UTC in daylight time, 08:00 otherwise.
  const sevenUtc = Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 0) + 1, 7)
  return pacificHour.format(sevenUtc) === "0" ? sevenUtc : sevenUtc + 3_600_000
}

export function classifyTtsFailure(
  error: unknown,
  httpStatus?: number,
  retryAfter?: string | null,
  now = Date.now(),
): TtsRequestFailure {
  return classify(error, httpStatus, retryAfter, now, {
    parseHttpDate: Date.parse,
    pacificMidnightAfter,
  })
}

export const ttsRequestRuntime: TtsRequestPorts = {
  now: () => Date.now(),
  schedule(callback, delayMs) {
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  },
  createController: () => new AbortController(),
  playbackChanged: () => new DOMException("Playback changed", "AbortError"),
  classifyFailure: classifyTtsFailure,
}

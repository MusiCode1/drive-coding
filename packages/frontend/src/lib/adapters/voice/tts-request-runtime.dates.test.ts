import { TtsRequestFailure } from "@drive-coding/voice-kit/tts-request-failure"
import { expect, test } from "vitest"
import { classifyTtsFailure } from "./tts-request-runtime"

const retryInfo = '{"error":{"code":429,"details":[{"retryDelay":"3s"}]}}'

test.each([
  ["Wed, 21 Oct 2015 07:28:00 GMT", 60_000],
  ["Wed, 21 Oct 2015 07:26:00 GMT", 0],
  ["invalid date", 3_000],
  ["-1", 0],
])("classifies Retry-After %s before falling back to RetryInfo", (header, expected) => {
  const now = Date.parse("2015-10-21T07:27:00Z")
  const failure = classifyTtsFailure(retryInfo, undefined, header, now)
  expect(failure).toBeInstanceOf(TtsRequestFailure)
  expect(failure.retryAfterMs).toBe(expected)
  expect(classifyTtsFailure(failure)).toBe(failure)
})

const pacificSummerMidnight = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "numeric",
  hourCycle: "h23",
}).format(Date.UTC(2026, 6, 1, 7))
const summerOffset = pacificSummerMidnight === "0" ? 0 : 3_600_000

test.each([
  ["2026-03-08T06:00:00Z", 7_200_000],
  ["2026-03-08T20:00:00Z", 39_600_000 + summerOffset],
  ["2026-11-01T06:00:00Z", 3_600_000 + summerOffset],
  ["2026-11-01T20:00:00Z", 43_200_000],
])("applies the existing Pacific daily quota reset from %s", (now, delay) => {
  const failure = classifyTtsFailure(
    '{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel"}]},{"retryDelay":"35s"}]}}',
    undefined,
    "1",
    Date.parse(now),
  )
  expect(failure).toMatchObject({ reason: "quota-exhausted", retryAfterMs: delay })
})

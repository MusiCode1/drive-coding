import { describe, expect, it } from "vitest"
import { goAwayDeadlineMs, isHandleRejected, reconnectPlan } from "./live-reconnect"

describe("Live reconnect policy", () => {
  it("uses two resumptions and then a fresh session when a handle is available", () => {
    expect(reconnectPlan({ hasHandle: true })).toEqual([
      { delayMs: 0, withHandle: true },
      { delayMs: 1_000, withHandle: true },
      { delayMs: 3_000, withHandle: false },
    ])
  })

  it("uses only fresh sessions without a handle", () => {
    expect(reconnectPlan({ hasHandle: false })).toEqual([
      { delayMs: 0, withHandle: false },
      { delayMs: 2_000, withHandle: false },
    ])
  })

  it("distinguishes a rejected handle from other policy closes", () => {
    expect(isHandleRejected({ code: 1008, reason: "BidiGenerateContent session not found" })).toBe(
      true,
    )
    expect(isHandleRejected({ code: 1008, reason: "inactivity" })).toBe(false)
    expect(isHandleRejected({ reason: "session not found" })).toBe(false)
    expect(isHandleRejected(undefined)).toBe(false)
  })

  it("keeps a 1.5 second margin before the server's deadline", () => {
    expect(goAwayDeadlineMs(50_000)).toBe(48_500)
    expect(goAwayDeadlineMs(null)).toBe(3_500)
    expect(goAwayDeadlineMs(1_000)).toBe(0)
  })
})

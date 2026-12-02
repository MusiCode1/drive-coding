import { describe, expect, it, vi } from "vitest"
import * as launchDecision from "../src/client/launch-decision.js"
import { decideAfterProbe } from "../src/client/launch-decision.js"
import { routeLaunchAfterProbe } from "../src/client/launch-orchestration.js"

describe("routeLaunchAfterProbe", () => {
  it("always routes through decideAfterProbe", () => {
    const spy = vi.spyOn(launchDecision, "decideAfterProbe")
    const probe = { state: "absent" as const }
    routeLaunchAfterProbe(probe, undefined, {
      attached: () => "attached",
      gone: () => "gone",
      failed: () => "failed",
      launch: () => ({ stop: false }),
    })
    expect(spy).toHaveBeenCalledWith(probe, undefined)
    spy.mockRestore()
  })

  it("stale + default intent continues to launch branch", () => {
    const launch = vi.fn(() => ({ stop: false as const }))
    const out = routeLaunchAfterProbe({ state: "stale" }, undefined, {
      attached: () => "x",
      gone: () => "x",
      failed: () => "x",
      launch,
    })
    expect(out).toEqual({ stop: false })
    expect(launch).toHaveBeenCalledOnce()
  })

  it("negative control: bypassing routeLaunchAfterProbe would launch on wedged probe", () => {
    const probe = { state: "wedged" as const }
    expect(decideAfterProbe(probe, undefined).action).toBe("failed")
    const wrongDirectLaunch = probe.state !== "alive"
    expect(wrongDirectLaunch).toBe(true)
  })
})

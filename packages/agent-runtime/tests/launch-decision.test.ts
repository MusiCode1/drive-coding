import { describe, expect, it } from "vitest"
import { decideAfterProbe } from "../src/client/launch-decision.js"

describe("decideAfterProbe", () => {
  it("alive → attach without launch", () => {
    const probe = { state: "alive" as const, info: { agentId: "a" } }
    expect(decideAfterProbe(probe, undefined)).toEqual({ action: "attached", probe })
    expect(decideAfterProbe(probe, "attachOnly")).toEqual({ action: "attached", probe })
  })

  it.each([
    ["absent", "attachOnly", "gone"],
    ["stale", "attachOnly", "gone"],
    ["wedged", "attachOnly", "failed"],
    ["unknown", "attachOnly", "failed"],
    ["absent", undefined, "launch"],
    ["stale", undefined, "launch"],
    ["wedged", undefined, "failed"],
    ["unknown", undefined, "failed"],
  ] as const)("probe %s intent=%s → %s", (state, intent, action) => {
    const probe = state === "unknown" ? { state, code: "ETIME" as const } : { state }
    const out = decideAfterProbe(probe, intent === "attachOnly" ? "attachOnly" : undefined)
    expect(out.action).toBe(action)
    if (action === "failed")
      expect(out).toMatchObject({ action: "failed", reason: expect.any(String) })
  })
})

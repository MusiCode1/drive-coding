import { describe, expect, it } from "vitest"
import {
  type HelperDeps,
  type HelperResponse,
  handleHelperRequest,
} from "../src/host/dc-agent-helper-core.js"

function deps(overrides: Partial<HelperDeps> & Pick<HelperDeps, "systemctlShow">): HelperDeps {
  return {
    systemctlStart: () => true,
    systemctlStop: () => true,
    credRoot: "/run/dc-launcher/creds",
    lockDir: "/run/dc-agent-helper/locks",
    flockRun: (_file, fn) => fn(),
    ...overrides,
  }
}

describe("dc-agent-helper-core", () => {
  const agentId = "00000000-0000-4000-8000-000000000001"
  const inv = "a".repeat(32)

  it("rejects unknown fields on start", () => {
    const res = handleHelperRequest(
      { action: "start", agentId, credPath: "/tmp/x" },
      deps({ systemctlShow: () => "inactive" }),
    )
    expect(res).toEqual({ ok: false, error: "unknown fields" })
  })

  it("rejects invalid agent id before lock/systemctl", () => {
    let showCalls = 0
    const res = handleHelperRequest(
      { action: "start", agentId: "not-a-uuid" },
      deps({
        systemctlShow: () => {
          showCalls += 1
          return "inactive"
        },
      }),
    )
    expect(res.ok).toBe(false)
    expect(showCalls).toBe(0)
  })

  it("fails when systemctl show errors on start", () => {
    const res = handleHelperRequest(
      { action: "start", agentId },
      deps({ systemctlShow: () => "error" }),
    )
    expect(res).toEqual({ ok: false, error: "unit state unavailable" })
  })

  it("rejects active unit on start", () => {
    const res = handleHelperRequest(
      { action: "start", agentId },
      deps({ systemctlShow: () => "active" }),
    )
    expect(res).toEqual({ ok: false, error: "unit already active" })
  })

  it("stop rejects stale invocation", () => {
    const res = handleHelperRequest(
      { action: "stop", agentId, invocationId: inv },
      deps({
        systemctlShow: () => "b".repeat(32),
      }),
    )
    expect(res).toEqual({ ok: false, error: "invocation mismatch" })
  })

  it("stop succeeds when invocation matches", () => {
    const res: HelperResponse = handleHelperRequest(
      { action: "stop", agentId, invocationId: inv },
      deps({
        systemctlShow: () => inv,
        systemctlStop: () => true,
      }),
    )
    expect(res).toEqual({ ok: true, invocationId: inv })
  })

  it("stops idempotently after the unit has already exited", () => {
    const result = handleHelperRequest(
      { action: "stop", agentId, invocationId: inv },
      deps({
        systemctlShow: () => "inactive",
        systemctlStop: () => {
          throw new Error("an inactive unit needs no stop job")
        },
      }),
    )
    expect(result).toEqual({ ok: true, invocationId: inv })
  })
})

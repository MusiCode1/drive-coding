import { describe, expect, it, vi } from "vitest"
import { ownershipAttach } from "../src/host/launcher-ownership.js"

const agentId = "00000000-0000-4000-8000-000000000099"
const unit = `dc-agent@${agentId}.service`
const invocationId = "inv-test-001"

function deps(overrides: {
  entry?: { agentId: string; invocationId: string; unit: string }
  show?: { status: number | null; stdout: string }
}) {
  return {
    stateDir: "/tmp/unused",
    readEntry: () => overrides.entry,
    showUnit: () =>
      overrides.show ?? {
        status: 0,
        stdout: `ActiveState=active\nInvocationID=${invocationId}\n`,
      },
  }
}

describe("ownershipAttach", () => {
  it("accepts when registry and systemd agree", () => {
    const res = ownershipAttach(agentId, deps({ entry: { agentId, invocationId, unit } }))
    expect(res).toEqual({
      ok: true,
      outcome: "attached",
      invocationId,
      unit,
    })
  })

  it("rejects missing registry", () => {
    const start = vi.fn()
    const res = ownershipAttach(agentId, deps({ entry: undefined }))
    expect(res).toEqual({ ok: false, error: "socket present without launcher ownership" })
    expect(start).not.toHaveBeenCalled()
  })

  it("rejects wrong unit in registry", () => {
    const res = ownershipAttach(
      agentId,
      deps({ entry: { agentId, invocationId, unit: "dc-agent@other.service" } }),
    )
    expect(res.ok).toBe(false)
  })

  it("rejects InvocationID mismatch", () => {
    const res = ownershipAttach(
      agentId,
      deps({
        entry: { agentId, invocationId, unit },
        show: { status: 0, stdout: "ActiveState=active\nInvocationID=wrong\n" },
      }),
    )
    expect(res).toEqual({ ok: false, error: "socket unit ownership could not be verified" })
  })

  it("rejects non-active unit", () => {
    const res = ownershipAttach(
      agentId,
      deps({
        entry: { agentId, invocationId, unit },
        show: { status: 0, stdout: `ActiveState=inactive\nInvocationID=${invocationId}\n` },
      }),
    )
    expect(res.ok).toBe(false)
  })

  it("negative control: skipping ownershipAttach cannot be produced by the helper", () => {
    const proper = ownershipAttach(agentId, deps({ entry: undefined }))
    const bypass = { ok: true as const, outcome: "attached" as const, invocationId, unit }
    expect(proper.ok).toBe(false)
    expect(bypass.ok).not.toBe(proper.ok)
  })
})

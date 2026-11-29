import { describe, expect, it, vi } from "vitest"
import { launchOrAttachAgent } from "../src/client/agent-launcher.js"
import * as launchOrchestration from "../src/client/launch-orchestration.js"
import { handleLaunch, type LaunchReq } from "../src/host/launcher-handle-launch.js"

const agentId = "00000000-0000-4000-8000-000000000012"

describe("shared launch core — production entrypoints", () => {
  it("local launchOrAttachAgent invokes routeLaunchAfterProbe before start", async () => {
    const spy = vi.spyOn(launchOrchestration, "routeLaunchAfterProbe")
    const start = vi.fn(async () => ({ ok: true as const, kind: "launched" as const, unit: null }))
    await launchOrAttachAgent(
      {
        agentId,
        cliKind: "cursor",
        cwd: "/tmp",
        socketDir: "/tmp/acp",
        env: {},
      },
      {
        probe: { probe: async () => ({ state: "absent" }) },
        process: { start, stopUnit: async () => false },
      },
    )
    expect(spy).toHaveBeenCalledOnce()
    spy.mockRestore()
  })

  it("handleLaunch invokes routeLaunchAfterProbe (validation order preserved)", async () => {
    const spy = vi.spyOn(launchOrchestration, "routeLaunchAfterProbe")
    const req: LaunchReq = {
      op: "launch",
      agentId,
      cliKind: "cursor",
      cwd: "/nope",
      modelOverride: null,
    }
    const res = await handleLaunch(req, { DC_LAUNCHER_CWD_ROOTS: "/tmp" })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain("cwd")
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it("negative control: wedged probe must not reach handlers.launch", () => {
    let launchBranch = false
    const routed = launchOrchestration.routeLaunchAfterProbe({ state: "wedged" }, undefined, {
      attached: () => "a",
      gone: () => "g",
      failed: () => "f",
      launch: () => {
        launchBranch = true
        return { stop: false }
      },
    })
    expect(launchBranch).toBe(false)
    expect(routed.stop).toBe(true)
  })
})

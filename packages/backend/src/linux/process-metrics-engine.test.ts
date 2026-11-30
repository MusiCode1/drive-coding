import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { collectAgentsProcessMetrics, type ProcIo } from "./process-metrics-engine.js"
import { UnitShowTimeout } from "./systemctl-show.js"

const agentId = "00000000-0000-4000-8000-000000000099"
const unit = `dc-agent-${agentId}.service`
const group = `/user.slice/${unit}`
const active = { active: true, invocationId: "live", controlGroup: group, mainPid: 9 }

function fixtureProc(): { proc: ProcIo; recyclePid: () => void; moveChild: () => void } {
  let starttime = 42
  let childGroup = group
  const proc: ProcIo = {
    cgroupRoot: "/sys/fs/cgroup",
    readStat: (pid) =>
      `${pid} (fixture) S ${pid === 9 ? 1 : 9} 0 0 0 -1 4194304 100 0 0 0 500 200 0 0 20 0 5 0 ${pid === 9 ? 1 : starttime} 0`,
    readStatus: (pid) => `VmRSS: ${pid === 9 ? 1024 : 0} kB\n`,
    readCgroup: (pid) => `0::${pid === 9 ? group : childGroup}\n`,
    readCgroupCpuStat: () => "usage_usec 0\n",
    readCgroupMemory: () => "10485760\n",
    walkIo: {
      readFile: (path) => (path === `/sys/fs/cgroup${group}/cgroup.procs` ? "9\n10\n" : undefined),
      readDir: () => [],
    },
  }
  return {
    proc,
    recyclePid() {
      starttime++
    },
    moveChild() {
      childGroup = "/external.scope"
    },
  }
}

const alwaysVerified = () => ({ ok: true as const, unit, invocationId: "live" })

describe("collectAgentsProcessMetrics", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("maps systemctl rows by unit name with .service suffix", async () => {
    const { proc } = fixtureProc()
    const showUnits = vi.fn(async (_units: string[]) => new Map([[unit, active]]))
    const snapshot = await collectAgentsProcessMetrics({
      agentIds: [agentId],
      unitForAgent: () => unit,
      envLabel: "local",
      clkTck: 100,
      proc,
      prevTicks: new Map(),
      unitCpuPrev: new Map(),
      deadlineMs: 500,
      showUnits,
      verifyOwnership: alwaysVerified,
    })
    expect(showUnits.mock.calls[0]?.[0]).toEqual([unit])
    expect(snapshot.agents[0]?.providerStatus).toBe("ok")
  })

  it("omits a process that left the cgroup without marking the agent truncated", async () => {
    const { proc, moveChild } = fixtureProc()
    const showUnits = vi.fn(async () => new Map([[unit, active]]))
    const first = await collectAgentsProcessMetrics({
      agentIds: [agentId],
      unitForAgent: () => unit,
      envLabel: "local",
      clkTck: 100,
      proc,
      prevTicks: new Map(),
      unitCpuPrev: new Map(),
      deadlineMs: 500,
      showUnits,
      verifyOwnership: alwaysVerified,
    })
    expect(first.agents[0]?.processes.map((p) => p.pid)).toEqual([9, 10])
    moveChild()
    const second = await collectAgentsProcessMetrics({
      agentIds: [agentId],
      unitForAgent: () => unit,
      envLabel: "local",
      clkTck: 100,
      proc,
      prevTicks: new Map(),
      unitCpuPrev: new Map(),
      deadlineMs: 500,
      showUnits,
      verifyOwnership: alwaysVerified,
    })
    expect(second.agents[0]?.processes.map((p) => p.pid)).toEqual([9])
    expect(second.agents[0]?.truncated).toBe(false)
  })

  it("withholds partial rows when the deadline expires before ownership recheck", async () => {
    const { proc } = fixtureProc()
    let now = 0
    vi.spyOn(performance, "now").mockImplementation(() => now)
    const showUnits = vi.fn(async () => new Map([[unit, active]]))
    vi.spyOn(proc, "readStatus").mockImplementation((pid) => {
      if (pid === 9) now = 500
      return `VmRSS: ${pid === 9 ? 1024 : 0} kB\n`
    })
    const snapshot = await collectAgentsProcessMetrics({
      agentIds: [agentId],
      unitForAgent: () => unit,
      envLabel: "local",
      clkTck: 100,
      proc,
      prevTicks: new Map(),
      unitCpuPrev: new Map(),
      deadlineMs: 500,
      showUnits,
      verifyOwnership: alwaysVerified,
    })
    const block = snapshot.agents[0]
    expect(block?.providerStatus).toBe("unavailable")
    expect(block?.providerReason).toBe("timeout")
    expect(block?.truncated).toBe(true)
    expect(block?.processTotalRss).toBeUndefined()
    expect(block?.processes).toEqual([])
    expect(showUnits).toHaveBeenCalledTimes(1)
  })

  it("marks the batch as timed out when systemctl exceeds its budget", async () => {
    const { proc } = fixtureProc()
    const showUnits = vi.fn().mockRejectedValue(new UnitShowTimeout())
    const snapshot = await collectAgentsProcessMetrics({
      agentIds: [agentId],
      unitForAgent: () => unit,
      envLabel: "local",
      clkTck: 100,
      proc,
      prevTicks: new Map(),
      unitCpuPrev: new Map(),
      deadlineMs: 500,
      showUnits,
      verifyOwnership: alwaysVerified,
    })
    expect(snapshot.agents[0]?.providerReason).toBe("timeout")
  })
})

import { describe, expect, it, vi } from "vitest"
import {
  collectLauncherMetrics,
  createLauncherMetricsSampler,
} from "../src/host/process-metrics-collect.js"
import type { ProcIo } from "../src/host/process-metrics-engine.js"
import { UnitShowTimeout } from "../src/host/systemctl-show.js"

const agentId = "00000000-0000-4000-8000-000000000099"
const unit = `dc-agent@${agentId}.service`
const group = `/system.slice/${unit}`
const active = { active: true, invocationId: "live", controlGroup: group, mainPid: 9 }

function fixture() {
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
  const showUnits = vi.fn(async () => new Map([[unit, active]]))
  const deps = {
    stateDir: "/tmp/unused",
    readEntry: () => ({ agentId, invocationId: "live", unit }),
    showUnits,
    proc,
  }
  return {
    deps,
    showUnits,
    recyclePid() {
      starttime++
    },
    moveChild() {
      childGroup = "/external.scope"
    },
  }
}

describe("collectLauncherMetrics", () => {
  it("reports the verified unit and preserves a real zero RSS", async () => {
    const { deps } = fixture()
    const snapshot = await collectLauncherMetrics([agentId], deps)
    const first = snapshot.agents[0]
    expect(first?.providerStatus).toBe("ok")
    expect(first?.processes.map(({ pid }) => pid)).toEqual([9, 10])
    expect(first?.processes[1]?.rss).toEqual({ status: "ok", value: 0 })
    expect(first?.processTotalRss?.value).toBe(1024 ** 2)
    expect(first?.unitMemory?.value).toBe(10 * 1024 ** 2)
  })

  it("rejects a foreign InvocationID for an otherwise active matching unit", async () => {
    const { deps } = fixture()
    const actual = await collectLauncherMetrics([agentId], {
      ...deps,
      readEntry: () => ({ agentId, invocationId: "foreign", unit }),
    })
    expect(actual.agents[0]).toMatchObject({
      providerStatus: "unavailable",
      providerReason: "unverified",
      processes: [],
    })
  })

  it("discards a sample if the unit changes between ownership reads", async () => {
    const { deps, showUnits } = fixture()
    showUnits
      .mockResolvedValueOnce(new Map([[unit, active]]))
      .mockResolvedValueOnce(new Map([[unit, { ...active, invocationId: "restarted" }]]))
    const actual = await collectLauncherMetrics([agentId], deps)
    expect(showUnits).toHaveBeenCalledTimes(2)
    expect(actual.agents[0]).toMatchObject({ providerStatus: "unavailable", processes: [] })
  })

  it("does not reuse CPU ticks after PID recycling and drops a process that leaves the unit", async () => {
    const { deps, recyclePid, moveChild } = fixture()
    await collectLauncherMetrics([agentId], deps)
    expect(
      (await collectLauncherMetrics([agentId], deps)).agents[0]?.processes[1]?.cpu.status,
    ).toBe("ok")
    recyclePid()
    expect(
      (await collectLauncherMetrics([agentId], deps)).agents[0]?.processes[1]?.cpu.status,
    ).toBe("warming")
    moveChild()
    const moved = (await collectLauncherMetrics([agentId], deps)).agents[0]
    expect(moved?.processes.map(({ pid }) => pid)).toEqual([9])
    expect(moved?.truncated).toBe(true)
  })

  it("marks the batch as timed out when systemctl exceeds its budget", async () => {
    const { deps, showUnits } = fixture()
    showUnits.mockRejectedValueOnce(new UnitShowTimeout())
    const snapshot = await collectLauncherMetrics([agentId], deps)
    expect(snapshot.agents[0]?.providerReason).toBe("timeout")
  })

  it("coalesces identical agent sets and defers different sets while sampling", async () => {
    const { deps, showUnits } = fixture()
    const sample = createLauncherMetricsSampler(deps)
    const first = sample([agentId])
    expect(first).toBeDefined()
    expect(sample([agentId, agentId])).toBe(first)
    expect(sample([])).toBeUndefined()
    const result = await first
    expect(await sample([agentId])).toEqual(result)
    expect(showUnits).toHaveBeenCalledTimes(2)
  })
})

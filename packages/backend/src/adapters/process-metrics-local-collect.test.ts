import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  clearAgentProcessIdentity,
  setAgentProcessIdentityForTests,
} from "./agent-process-identity.js"

const agentId = "00000000-0000-4000-8000-000000000099"
const unit = `dc-agent-${agentId}.service`
const group = `/user.slice/${unit}`

const statLine =
  "9 (sidecar) S 1 0 0 0 -1 4194304 100 0 0 0 500 200 0 0 20 0 5 0 100 0 0 0"

const mockProc = {
  cgroupRoot: "/sys/fs/cgroup",
  readStat: vi.fn(() => statLine),
  readCgroup: vi.fn(() => `0::${group}\n`),
  readStatus: vi.fn(() => "VmRSS: 1024 kB\n"),
  readCgroupCpuStat: vi.fn(() => "usage_usec 0\n"),
  readCgroupMemory: vi.fn(() => "10485760\n"),
  walkIo: {
    readFile: vi.fn(() => "9\n"),
    readDir: vi.fn(() => [] as string[]),
  },
}

vi.mock("../linux/linux-proc-io.js", () => ({
  productionProcIo: () => mockProc,
  linuxClkTck: () => 100,
}))

const showUnits = vi.fn(async (units: string[]) => {
  const rows = new Map<string, { active: boolean; invocationId: string; controlGroup: string; mainPid: number | null }>()
  for (const u of units) {
    rows.set(u, {
      active: true,
      invocationId: "live",
      controlGroup: group,
      mainPid: 9,
    })
  }
  return rows
})

vi.mock("../linux/systemctl-show.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../linux/systemctl-show.js")>()
  return {
    ...actual,
    systemctlShowBatch: (...args: unknown[]) => showUnits(...(args as [string[]])),
  }
})

vi.mock("../acp/open-connection.js", () => ({
  selectProviderRoute: () => "sidecar",
}))

describe("collectLocalProcessMetrics", () => {
  beforeEach(async () => {
    const { clearLocalProcessMetricsCachesForTests } = await import("./process-metrics-local-collect.js")
    clearLocalProcessMetricsCachesForTests()
    clearAgentProcessIdentity(agentId)
    setAgentProcessIdentityForTests(agentId, { pid: 9, starttime: 100 })
    vi.clearAllMocks()
    mockProc.readStat.mockImplementation(() => statLine)
    mockProc.readCgroup.mockImplementation(() => `0::${group}\n`)
    showUnits.mockImplementation(async (units: string[]) => {
      const rows = new Map()
      for (const u of units) {
        rows.set(u, {
          active: true,
          invocationId: "live",
          controlGroup: group,
          mainPid: 9,
        })
      }
      return rows
    })
  })

  it("verifies ownership when cgroup, MainPID, and starttime match", async () => {
    const { collectLocalProcessMetrics } = await import("./process-metrics-local-collect.js")
    const out = await collectLocalProcessMetrics({
      agentIds: [agentId],
      getCliKind: () => "cursor",
      systemdUser: true,
    })
    expect(out.agents[0]?.providerStatus).toBe("ok")
  })

  it("rejects when captured pid cgroup does not match unit ControlGroup", async () => {
    mockProc.readCgroup.mockImplementation(() => "0::/foreign.slice\n")
    const { collectLocalProcessMetrics } = await import("./process-metrics-local-collect.js")
    const out = await collectLocalProcessMetrics({
      agentIds: [agentId],
      getCliKind: () => "cursor",
      systemdUser: true,
    })
    expect(out.agents[0]).toMatchObject({
      providerStatus: "unavailable",
      providerReason: "unverified",
      processes: [],
    })
  })

  it("rejects when MainPID differs from captured sidecar pid", async () => {
    showUnits.mockImplementation(async (units: string[]) => {
      const rows = new Map()
      for (const u of units) {
        rows.set(u, {
          active: true,
          invocationId: "live",
          controlGroup: group,
          mainPid: 99,
        })
      }
      return rows
    })
    const { collectLocalProcessMetrics } = await import("./process-metrics-local-collect.js")
    const out = await collectLocalProcessMetrics({
      agentIds: [agentId],
      getCliKind: () => "cursor",
      systemdUser: true,
    })
    expect(out.agents[0]?.providerReason).toBe("unverified")
  })

  it("rejects when starttime on disk drifted from capture", async () => {
    mockProc.readStat.mockImplementation(
      () => "9 (sidecar) S 1 0 0 0 -1 4194304 100 0 0 0 500 200 0 0 20 0 5 0 101 0 0 0",
    )
    const { collectLocalProcessMetrics } = await import("./process-metrics-local-collect.js")
    const out = await collectLocalProcessMetrics({
      agentIds: [agentId],
      getCliKind: () => "cursor",
      systemdUser: true,
    })
    expect(out.agents[0]?.providerReason).toBe("unverified")
  })
})
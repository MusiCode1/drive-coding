import { PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { getProcessDiag, resetProcessDiagCacheForTests } from "./process-diag-collector.js"

vi.mock("@drive-coding/agent-runtime/client", () => ({
  agentUnitName: (id: string) => `dc-agent-${id}`,
  callLauncherMetrics: vi.fn(async () => ({
    ok: true as const,
    sampledAt: Date.now(),
    agents: [],
    truncated: false,
  })),
  hasSystemdUser: () => false,
  isRemoteLauncherEnv: () => false,
}))

const agentId = "00000000-0000-4000-8000-000000000001"
const listAgentIds = vi.fn(() => [agentId])

describe("process-diag-collector", () => {
  beforeEach(() => {
    resetProcessDiagCacheForTests()
    vi.clearAllMocks()
    listAgentIds.mockReturnValue([agentId])
  })

  it("coalesces parallel refresh into one sample", async () => {
    const deps = {
      listAgentIds,
      env: {} as NodeJS.ProcessEnv,
    }
    const [a, b] = await Promise.all([getProcessDiag(deps), getProcessDiag(deps)])
    expect(a.sampledAt).toBe(b.sampledAt)
    expect(listAgentIds).toHaveBeenCalledTimes(1)
  })

  it("returns cached sample within 2s without re-listing", async () => {
    const deps = {
      listAgentIds,
      env: {} as NodeJS.ProcessEnv,
    }
    await getProcessDiag(deps)
    await getProcessDiag(deps)
    expect(listAgentIds).toHaveBeenCalledTimes(1)
  })

  it("returns BE block even when split launcher unavailable", async () => {
    const { callLauncherMetrics } = await import("@drive-coding/agent-runtime/client")
    vi.mocked(callLauncherMetrics).mockResolvedValueOnce({ ok: false, error: "timeout" })
    const deps = {
      listAgentIds,
      env: { AGENT_LAUNCHER_SOCKET: "/no/such.sock" } as NodeJS.ProcessEnv,
    }
    const body = await getProcessDiag(deps)
    expect(body.source).toBe("split")
    expect(body.launcherAvailable).toBe(false)
    expect(body.backend.rss.status).toBe("ok")
    expect(body.agents[0]?.providerStatus).toBe("unavailable")
  })

  it("keeps a fresh backend and unavailable agent rows on a launcher deadline", async () => {
    const { callLauncherMetrics } = await import("@drive-coding/agent-runtime/client")
    vi.mocked(callLauncherMetrics).mockImplementationOnce(async (_path, _request, opts) => {
      await new Promise((resolve) => setTimeout(resolve, opts?.deadlineMs))
      return { ok: false, error: "timeout" }
    })
    const before = Date.now()
    const body = await getProcessDiag({
      listAgentIds,
      env: { AGENT_LAUNCHER_SOCKET: "/tmp/test.sock" },
    })
    expect(body.backendSampledAt).toBeGreaterThanOrEqual(before)
    expect(body.launcherAvailable).toBe(false)
    expect(body.agents).toEqual([
      {
        agentId,
        providerStatus: "unavailable",
        providerReason: "timeout",
        processes: [],
        truncated: false,
      },
    ])
  })

  it("respects agent cap", async () => {
    listAgentIds.mockReturnValueOnce(
      Array.from(
        { length: 40 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      ),
    )
    const deps = {
      listAgentIds,
      env: {} as NodeJS.ProcessEnv,
    }
    const body = await getProcessDiag(deps)
    expect(body.truncated).toBe(true)
    expect(body.agents.length).toBeLessThanOrEqual(PROCESS_DIAG_LIMITS.maxAgents)
  })
})

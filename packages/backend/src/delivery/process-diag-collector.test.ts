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

const registry = {
  list: vi.fn(async () => [{ id: "00000000-0000-4000-8000-000000000001" }]),
}

const getRuntimeInfo = vi.fn(() => ({ pid: 100 }))

describe("process-diag-collector", () => {
  beforeEach(() => {
    resetProcessDiagCacheForTests()
    vi.clearAllMocks()
    registry.list.mockResolvedValue([{ id: "00000000-0000-4000-8000-000000000001" }])
  })

  it("coalesces parallel refresh into one sample", async () => {
    const deps = {
      registry: registry as never,
      getRuntimeInfo,
      env: {} as NodeJS.ProcessEnv,
    }
    const [a, b] = await Promise.all([getProcessDiag(deps), getProcessDiag(deps)])
    expect(a.sampledAt).toBe(b.sampledAt)
    expect(registry.list).toHaveBeenCalledTimes(1)
  })

  it("returns cached sample within 2s without re-listing", async () => {
    const deps = {
      registry: registry as never,
      getRuntimeInfo,
      env: {} as NodeJS.ProcessEnv,
    }
    await getProcessDiag(deps)
    await getProcessDiag(deps)
    expect(registry.list).toHaveBeenCalledTimes(1)
  })

  it("returns BE block even when split launcher unavailable", async () => {
    const { callLauncherMetrics } = await import("@drive-coding/agent-runtime/client")
    vi.mocked(callLauncherMetrics).mockResolvedValueOnce({ ok: false, error: "timeout" })
    const deps = {
      registry: registry as never,
      getRuntimeInfo,
      env: { AGENT_LAUNCHER_SOCKET: "/no/such.sock" } as NodeJS.ProcessEnv,
    }
    const body = await getProcessDiag(deps)
    expect(body.source).toBe("split")
    expect(body.launcherAvailable).toBe(false)
    expect(body.backend.rss.status).toBe("ok")
    expect(body.agents[0]?.providerStatus).toBe("unavailable")
  })

  it("respects agent cap", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    }))
    registry.list.mockResolvedValueOnce(many)
    const deps = {
      registry: registry as never,
      getRuntimeInfo,
      env: {} as NodeJS.ProcessEnv,
    }
    const body = await getProcessDiag(deps)
    expect(body.truncated).toBe(true)
    expect(body.agents.length).toBeLessThanOrEqual(PROCESS_DIAG_LIMITS.maxAgents)
  })
})

import { PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { getProcessDiag, resetProcessDiagCacheForTests } from "./process-diag-collector.js"

vi.mock("../adapters/process-metrics-local-collect.js", () => ({
  collectLocalProcessMetrics: vi.fn(async (deps: { agentIds: string[] }) => ({
    sampledAt: Date.now(),
    agents: deps.agentIds.map((agentId) => ({
      agentId,
      providerStatus: "unavailable" as const,
      providerReason: "unsupported" as const,
      processes: [],
      truncated: false,
    })),
    truncated: false,
  })),
}))

const agentId = "00000000-0000-4000-8000-000000000001"
const listAgentIds = vi.fn(() => [agentId])
const getCliKind = vi.fn(() => "cursor" as const)

describe("process-diag-collector", () => {
  beforeEach(() => {
    resetProcessDiagCacheForTests()
    vi.clearAllMocks()
    listAgentIds.mockReturnValue([agentId])
  })

  it("coalesces parallel refresh into one sample", async () => {
    const deps = {
      listAgentIds,
      getCliKind,
      systemdUser: false,
    }
    const [a, b] = await Promise.all([getProcessDiag(deps), getProcessDiag(deps)])
    expect(a.sampledAt).toBe(b.sampledAt)
    expect(listAgentIds).toHaveBeenCalledTimes(1)
  })

  it("returns cached sample within 2s without re-listing", async () => {
    const deps = {
      listAgentIds,
      getCliKind,
      systemdUser: false,
    }
    await getProcessDiag(deps)
    await getProcessDiag(deps)
    expect(listAgentIds).toHaveBeenCalledTimes(1)
  })

  it("respects agent cap", async () => {
    listAgentIds.mockReturnValueOnce(
      Array.from(
        { length: 40 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      ),
    )
    const body = await getProcessDiag({
      listAgentIds,
      getCliKind,
      systemdUser: false,
    })
    expect(body.truncated).toBe(true)
    expect(body.agents.length).toBeLessThanOrEqual(PROCESS_DIAG_LIMITS.maxAgents)
    expect(body.source).toBe("local")
  })
})
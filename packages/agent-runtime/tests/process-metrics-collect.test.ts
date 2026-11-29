import { describe, expect, it } from "vitest"
import { collectLauncherMetrics } from "../src/host/process-metrics-collect.js"
import { parseSystemctlShow } from "../src/host/systemctl-show.js"

const agentId = "00000000-0000-4000-8000-000000000099"

describe("collectLauncherMetrics ownership", () => {
  it("marks unverified when InvocationID mismatches registry", async () => {
    const res = await collectLauncherMetrics([agentId], {
      stateDir: "/tmp/unused",
      readEntry: () => ({
        agentId,
        invocationId: "bbb",
        unit: `dc-agent@${agentId}.service`,
      }),
    })
    expect(res.agents[0]?.providerStatus).toBe("unavailable")
    expect(res.agents[0]?.providerReason).toBe("unverified")
  })

  it("parseSystemctlShow tolerates MainPID before ActiveState", () => {
    const map = parseSystemctlShow(`Id=x.service\nMainPID=9\nActiveState=active\n`)
    expect(map.get("x.service")?.mainPid).toBe(9)
    expect(map.get("x.service")?.active).toBe(true)
  })
})

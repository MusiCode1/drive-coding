import { PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import { linuxClkTck } from "./clk-tck.js"
import { type LauncherRegistryEntry, readRegistryEntry } from "./launcher-registry.js"
import { productionProcIo } from "./linux-proc-io.js"
import { ownershipMatchesEntry, unitForAgent } from "./ownership-predicate.js"
import { collectAgentsProcessMetrics } from "./process-metrics-engine.js"
import { systemctlShowBatch } from "./systemctl-show.js"

const launcherPrevTicks = new Map()
const launcherUnitCpuPrev = new Map()

export type CollectLauncherMetricsDeps = {
  stateDir: string
  deadlineMs?: number
  readEntry?: (agentId: string) => LauncherRegistryEntry | undefined
}

export async function collectLauncherMetrics(agentIds: string[], deps: CollectLauncherMetricsDeps) {
  const read = deps.readEntry ?? ((id) => readRegistryEntry(deps.stateDir, id))
  const deadlineMs = deps.deadlineMs ?? PROCESS_DIAG_LIMITS.collectDeadlineMs
  const proc = productionProcIo()

  return collectAgentsProcessMetrics({
    agentIds,
    unitForAgent: unitForAgent,
    envLabel: "split",
    clkTck: linuxClkTck(),
    proc,
    prevTicks: launcherPrevTicks,
    unitCpuPrev: launcherUnitCpuPrev,
    deadlineMs,
    showUnits: (units, timeoutMs) => systemctlShowBatch(units, { timeoutMs }),
    verifyOwnership(agentId, show, _reverify) {
      const entry = read(agentId)
      const unit = unitForAgent(agentId)
      if (!ownershipMatchesEntry(agentId, entry, show) || !show.controlGroup) {
        return { ok: false as const, reason: "unverified" as const }
      }
      if (show.mainPid === null) return { ok: false as const, reason: "unverified" as const }
      return { ok: true as const, unit, invocationId: entry.invocationId }
    },
  })
}

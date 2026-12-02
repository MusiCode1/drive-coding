import { PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import { linuxClkTck } from "./clk-tck.js"
import { type LauncherRegistryEntry, readRegistryEntry } from "./launcher-registry.js"
import { productionProcIo } from "./linux-proc-io.js"
import { ownershipMatchesEntry, unitForAgent } from "./ownership-predicate.js"
import {
  collectAgentsProcessMetrics,
  type ProcessMetricsEngineOpts,
} from "./process-metrics-engine.js"
import { systemctlShowBatch } from "./systemctl-show.js"

const launcherPrevTicks = new Map()
const launcherUnitCpuPrev = new Map()

export type CollectLauncherMetricsDeps = {
  stateDir: string
  deadlineMs?: number
  showUnits?: ProcessMetricsEngineOpts["showUnits"]
  proc?: ProcessMetricsEngineOpts["proc"]
  readEntry?: (agentId: string) => LauncherRegistryEntry | undefined
}

export async function collectLauncherMetrics(agentIds: string[], deps: CollectLauncherMetricsDeps) {
  const read = deps.readEntry ?? ((id) => readRegistryEntry(deps.stateDir, id))
  const deadlineMs = deps.deadlineMs ?? PROCESS_DIAG_LIMITS.collectDeadlineMs
  const proc = deps.proc ?? productionProcIo()

  return collectAgentsProcessMetrics({
    agentIds,
    unitForAgent: unitForAgent,
    envLabel: "split",
    clkTck: linuxClkTck(),
    proc,
    prevTicks: launcherPrevTicks,
    unitCpuPrev: launcherUnitCpuPrev,
    deadlineMs,
    showUnits: deps.showUnits ?? ((units, timeoutMs) => systemctlShowBatch(units, { timeoutMs })),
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

/** Share identical requests and keep one collection in flight per launcher. */
export function createLauncherMetricsSampler(deps: CollectLauncherMetricsDeps) {
  type Sample = Awaited<ReturnType<typeof collectLauncherMetrics>>
  let active: { key: string; result: Promise<Sample> } | undefined
  let last: { key: string; at: number; result: Sample } | undefined
  return (agentIds: string[]) => {
    const ids = Array.from(new Set(agentIds)).sort()
    const key = ids.join(",")
    if (last?.key === key && Date.now() - last.at < PROCESS_DIAG_LIMITS.sampleIntervalMs) {
      return Promise.resolve(last.result)
    }
    if (active) return active.key === key ? active.result : undefined
    const result = collectLauncherMetrics(ids, deps)
      .then((sample) => {
        last = { key, at: Date.now(), result: sample }
        return sample
      })
      .finally(() => {
        active = undefined
      })
    active = { key, result }
    return result
  }
}

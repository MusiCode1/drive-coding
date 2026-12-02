import { agentUnitName, hasSystemdUser } from "@drive-coding/agent-runtime/client"
import { linuxClkTck, productionProcIo } from "@drive-coding/agent-runtime/host/linux-proc-io"
import { collectAgentsProcessMetrics } from "@drive-coding/agent-runtime/host/process-metrics-engine"
import { systemctlShowBatch } from "@drive-coding/agent-runtime/host/systemctl-show"
import { PROCESS_DIAG_LIMITS, parseProcStatLine } from "@drive-coding/core"
import { getAgentProcessIdentity } from "./agent-process-identity.js"

const localPrevTicks = new Map()
const localUnitCpuPrev = new Map()

function localUnit(agentId: string): string {
  return `${agentUnitName(agentId)}.service`
}

export async function collectLocalProcessMetrics(
  agentIds: string[],
  deadlineMs: number = PROCESS_DIAG_LIMITS.collectDeadlineMs,
) {
  if (!hasSystemdUser()) {
    return {
      sampledAt: Date.now(),
      agents: agentIds.map((agentId) => ({
        agentId,
        providerStatus: "unavailable" as const,
        providerReason: "unsupported" as const,
        processes: [],
        truncated: false,
      })),
      truncated: false,
    }
  }

  const proc = productionProcIo()

  return collectAgentsProcessMetrics({
    agentIds,
    unitForAgent: localUnit,
    envLabel: "local",
    clkTck: linuxClkTck(),
    proc,
    prevTicks: localPrevTicks,
    unitCpuPrev: localUnitCpuPrev,
    deadlineMs,
    showUnits: (units, timeoutMs) => systemctlShowBatch(units, { user: true, timeoutMs }),
    verifyOwnership(agentId, show) {
      const unit = localUnit(agentId)
      const captured = getAgentProcessIdentity(agentId)
      if (captured === undefined) return { ok: false as const, reason: "unverified" as const }
      if (!show.active) return { ok: false as const, reason: "unverified" as const }
      if (show.mainPid !== captured.pid)
        return { ok: false as const, reason: "unverified" as const }
      const statLine = proc.readStat(captured.pid)
      const stat = statLine ? parseProcStatLine(statLine) : undefined
      if (!stat || stat.starttime !== captured.starttime) {
        return { ok: false as const, reason: "unverified" as const }
      }
      if (show.controlGroup.length === 0) {
        return { ok: false as const, reason: "unverified" as const }
      }
      return { ok: true as const, unit }
    },
  })
}

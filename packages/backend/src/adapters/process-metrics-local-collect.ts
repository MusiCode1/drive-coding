import type { SpawnBridgeInput } from "@drive-coding/provider/spawn"
import { PROCESS_DIAG_LIMITS, parseProcStatLine } from "@drive-coding/core"
import { agentUnitName } from "../agents/agent-launcher.js"
import { selectProviderRoute } from "../acp/open-connection.js"
import { collectAgentsProcessMetrics } from "../linux/process-metrics-engine.js"
import { linuxClkTck, productionProcIo } from "../linux/linux-proc-io.js"
import { systemctlShowBatch } from "../linux/systemctl-show.js"
import { getAgentProcessIdentity } from "./agent-process-identity.js"

const localPrevTicks = new Map()
const localUnitCpuPrev = new Map()

/** Test helper — isolate module-level CPU delta state between cases. */
export function clearLocalProcessMetricsCachesForTests(): void {
  localPrevTicks.clear()
  localUnitCpuPrev.clear()
}

function localUnit(agentId: string): string {
  return `${agentUnitName(agentId)}.service`
}

function cgroupOfPid(proc: ReturnType<typeof productionProcIo>, pid: number): string | undefined {
  return proc
    .readCgroup(pid)
    ?.split("\n")
    .find((line) => line.startsWith("0::"))
    ?.slice(3)
}

export type LocalCollectDeps = {
  agentIds: string[]
  getCliKind: (agentId: string) => SpawnBridgeInput["cliKind"] | undefined
  systemdUser: boolean
  deadlineMs?: number
}

export async function collectLocalProcessMetrics(deps: LocalCollectDeps) {
  const { agentIds, getCliKind, systemdUser } = deps
  const deadlineMs = deps.deadlineMs ?? PROCESS_DIAG_LIMITS.collectDeadlineMs

  const unsupportedFor = (id: string) => ({
    agentId: id,
    providerStatus: "unavailable" as const,
    providerReason: "unsupported" as const,
    processes: [],
    truncated: false,
  })

  if (!systemdUser) {
    return {
      sampledAt: Date.now(),
      agents: agentIds.map(unsupportedFor),
      truncated: false,
    }
  }

  const proc = productionProcIo()
  const sidecarIds = agentIds.filter((id) => {
    const cliKind = getCliKind(id)
    return cliKind !== undefined && selectProviderRoute(cliKind) === "sidecar"
  })

  const sampled =
    sidecarIds.length === 0
      ? { sampledAt: Date.now(), agents: [], truncated: false }
      : await collectAgentsProcessMetrics({
          agentIds: sidecarIds,
          unitForAgent: localUnit,
          envLabel: "local",
          clkTck: linuxClkTck(),
          proc,
          prevTicks: localPrevTicks,
          unitCpuPrev: localUnitCpuPrev,
          deadlineMs,
          showUnits: (units, timeoutMs) => systemctlShowBatch(units, { user: true, timeoutMs }),
          verifyOwnership(agentId, show, _reverify) {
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
            const cgroup = cgroupOfPid(proc, captured.pid)
            if (
              cgroup === undefined ||
              (cgroup !== show.controlGroup && !cgroup.startsWith(`${show.controlGroup}/`))
            ) {
              return { ok: false as const, reason: "unverified" as const }
            }
            return { ok: true as const, unit, invocationId: show.invocationId }
          },
        })

  const byId = new Map(sampled.agents.map((a) => [a.agentId, a]))
  const agents = agentIds.map((agentId) => {
    const cliKind = getCliKind(agentId)
    if (cliKind === undefined || selectProviderRoute(cliKind) !== "sidecar") {
      return unsupportedFor(agentId)
    }
    return (
      byId.get(agentId) ?? {
        agentId,
        providerStatus: "unavailable" as const,
        providerReason: "unverified" as const,
        processes: [],
        truncated: false,
      }
    )
  })

  return {
    sampledAt: sampled.sampledAt,
    agents,
    truncated: sampled.truncated,
  }
}
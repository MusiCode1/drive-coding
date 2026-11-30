import { performance } from "node:perf_hooks"
import {
  type AgentProcessBlock,
  cpuPercentFromDelta,
  type MetricReason,
  PROCESS_DIAG_LIMITS,
  type ProcessRow,
  parseProcStatLine,
  parseVmRssBytesFromStatus,
  type ScalarMetric,
} from "@drive-coding/core"
import { type CgroupWalkIo, collectCgroupProcessIds } from "./cgroup-pids.js"
import { type UnitShowRow, UnitShowTimeout } from "./systemctl-show.js"

export type ProcIo = {
  cgroupRoot: string
  readStat: (pid: number) => string | undefined
  readCgroup: (pid: number) => string | undefined
  readStatus: (pid: number) => string | undefined
  readCgroupCpuStat: (controlGroup: string) => string | undefined
  readCgroupMemory: (controlGroup: string) => string | undefined
  walkIo: CgroupWalkIo
}

type PrevTick = { utime: number; stime: number; monoNs: bigint }
type UnitCpuPrev = { usageUsec: number; monoNs: bigint }

export const MAX_PREV_TICKS = 512

export type OwnershipVerdict =
  | { ok: true; unit: string; invocationId?: string }
  | { ok: false; reason: MetricReason }

export type ProcessMetricsEngineOpts = {
  agentIds: string[]
  unitForAgent: (agentId: string) => string
  envLabel: "local"
  clkTck: number
  proc: ProcIo
  prevTicks: Map<string, PrevTick>
  unitCpuPrev: Map<string, UnitCpuPrev>
  verifyOwnership: (agentId: string, show: UnitShowRow, reverify: boolean) => OwnershipVerdict
  showUnits: (units: string[], timeoutMs: number) => Promise<Map<string, UnitShowRow>>
  deadlineMs: number
}

function metricOk(value: number): ScalarMetric {
  return { value, status: "ok" }
}

function metricWarm(): ScalarMetric {
  return { status: "warming" }
}

function metricUnavail(reason: MetricReason): ScalarMetric {
  return { status: "unavailable", reason }
}

function parseUnitMemory(raw: string | undefined): ScalarMetric | undefined {
  if (raw === undefined) return metricUnavail("unsupported")
  const t = raw.trim()
  if (!/^\d+$/.test(t)) return metricUnavail("unsupported")
  const n = Number(t)
  if (!Number.isSafeInteger(n)) return metricUnavail("unsupported")
  return metricOk(n)
}

function parseUsageUsec(cpuStat: string | undefined): number | undefined {
  if (cpuStat === undefined) return undefined
  for (const line of cpuStat.split("\n")) {
    if (line.startsWith("usage_usec")) {
      const n = Number(line.split(/\s+/)[1])
      return Number.isFinite(n) ? n : undefined
    }
  }
  return undefined
}

function unitCpuMetric(
  unit: string,
  controlGroup: string,
  proc: ProcIo,
  unitCpuPrev: Map<string, UnitCpuPrev>,
): ScalarMetric | undefined {
  const usage = parseUsageUsec(proc.readCgroupCpuStat(controlGroup))
  if (usage === undefined) return metricUnavail("unsupported")
  const monoNs = BigInt(Math.round(performance.now() * 1e6))
  const prev = unitCpuPrev.get(unit)
  if (prev === undefined) {
    unitCpuPrev.set(unit, { usageUsec: usage, monoNs })
    return metricWarm()
  }
  const dUsec = usage - prev.usageUsec
  const dSec = Number(monoNs - prev.monoNs) / 1e9
  unitCpuPrev.set(unit, { usageUsec: usage, monoNs })
  if (dSec <= 0 || dUsec < 0) return metricWarm()
  const pct = Math.round(((100 * (dUsec / 1e6)) / dSec) * 10) / 10
  return metricOk(pct)
}

function tickKey(agentId: string, pid: number, starttime: number): string {
  return `${agentId}:${pid}:${starttime}`
}

function prunePrevTicks(map: Map<string, PrevTick>, live: Set<string>): void {
  for (const k of map.keys()) {
    if (!live.has(k)) map.delete(k)
  }
  while (map.size > MAX_PREV_TICKS) {
    const first = map.keys().next().value
    if (first === undefined) break
    map.delete(first)
  }
}

function currentCgroupPath(proc: ProcIo, pid: number): string | undefined {
  return proc
    .readCgroup(pid)
    ?.split("\n")
    .find((line) => line.startsWith("0::"))
    ?.slice(3)
}

function sampleProcess(
  agentId: string,
  pid: number,
  envLabel: string,
  controlGroup: string,
  opts: Pick<ProcessMetricsEngineOpts, "clkTck" | "proc" | "prevTicks">,
): ProcessRow | undefined {
  const statLine = opts.proc.readStat(pid)
  if (statLine === undefined) return undefined
  const stat = parseProcStatLine(statLine)
  if (!stat) return undefined
  const statusBody = opts.proc.readStatus(pid)
  const rssBytes = statusBody === undefined ? undefined : parseVmRssBytesFromStatus(statusBody)
  const rss: ScalarMetric = rssBytes === undefined ? metricUnavail("gone") : metricOk(rssBytes)

  const current = parseProcStatLine(opts.proc.readStat(pid) ?? "")
  const group = currentCgroupPath(opts.proc, pid)
  if (
    current?.starttime !== stat.starttime ||
    (group !== controlGroup && !group?.startsWith(`${controlGroup}/`))
  )
    return undefined

  const key = tickKey(agentId, pid, stat.starttime)
  const monoNs = BigInt(Math.round(performance.now() * 1e6))
  const prev = opts.prevTicks.get(key)
  let cpu: ScalarMetric
  if (opts.clkTck <= 0) {
    cpu = metricUnavail("unsupported")
  } else if (prev === undefined) {
    opts.prevTicks.set(key, { utime: stat.utime, stime: stat.stime, monoNs })
    cpu = metricWarm()
  } else {
    const pct = cpuPercentFromDelta(prev, { ...stat, monoNs }, opts.clkTck)
    opts.prevTicks.set(key, { utime: stat.utime, stime: stat.stime, monoNs })
    cpu = pct === undefined ? metricWarm() : metricOk(pct)
  }
  return {
    pid,
    ppid: stat.ppid,
    name: stat.comm,
    envLabel,
    rss,
    cpu,
  }
}

function remainingMs(deadlineAt: number): number {
  return Math.max(0, Math.floor(deadlineAt - performance.now()))
}

async function collectWithinDeadline(
  opts: ProcessMetricsEngineOpts,
): Promise<{ sampledAt: number; agents: AgentProcessBlock[]; truncated: boolean }> {
  const deadlineAt = performance.now() + opts.deadlineMs
  const capped = opts.agentIds.slice(0, PROCESS_DIAG_LIMITS.maxAgents)
  const units = capped.map((id) => opts.unitForAgent(id))

  if (remainingMs(deadlineAt) <= 0) return timeoutAgents(capped, opts.unitForAgent)
  const show1 = await opts.showUnits(units, Math.min(400, remainingMs(deadlineAt)))
  if (remainingMs(deadlineAt) <= 0) {
    return timeoutAgents(capped, opts.unitForAgent)
  }

  const agents: AgentProcessBlock[] = []
  const pending: Array<{
    agentId: string
    unit: string
    show: UnitShowRow
    block: Omit<AgentProcessBlock, "providerStatus"> & { processes: ProcessRow[] }
  }> = []
  let totalProcesses = 0
  let truncated = capped.length < opts.agentIds.length
  const liveTickKeys = new Set<string>()

  for (const agentId of capped) {
    if (remainingMs(deadlineAt) <= 0) {
      agents.push(unavailAgent(agentId, opts.unitForAgent(agentId), "timeout"))
      continue
    }
    const unit = opts.unitForAgent(agentId)
    const showRow = show1.get(unit)
    if (showRow === undefined) {
      agents.push(unavailAgent(agentId, unit, "unverified"))
      continue
    }
    const own1 = opts.verifyOwnership(agentId, showRow, false)
    if (!own1.ok) {
      agents.push(unavailAgent(agentId, unit, own1.reason))
      continue
    }

    const { pids, truncated: cgroupTrunc } = collectCgroupProcessIds(
      showRow.controlGroup,
      opts.proc.cgroupRoot,
      { maxPids: PROCESS_DIAG_LIMITS.maxProcessesPerAgent, maxGroups: 64 },
      opts.proc.walkIo,
    )
    if (pids.length === 0 && showRow.controlGroup.length > 0) {
      agents.push(unavailAgent(agentId, unit, "unsupported"))
      continue
    }

    const processes: ProcessRow[] = []
    let agentTruncated = cgroupTrunc
    for (const pid of pids) {
      if (processes.length >= PROCESS_DIAG_LIMITS.maxProcessesPerAgent) {
        agentTruncated = true
        truncated = true
        break
      }
      if (totalProcesses >= PROCESS_DIAG_LIMITS.maxProcessesTotal) {
        agentTruncated = true
        truncated = true
        break
      }
      if (remainingMs(deadlineAt) <= 0) {
        agentTruncated = true
        break
      }
      const row = sampleProcess(agentId, pid, opts.envLabel, showRow.controlGroup, opts)
      if (row) {
        const st = opts.proc.readStat(pid)
        const parsed = st ? parseProcStatLine(st) : undefined
        if (parsed) liveTickKeys.add(tickKey(agentId, pid, parsed.starttime))
        processes.push(row)
        totalProcesses++
      }
    }
    if (remainingMs(deadlineAt) <= 0 && processes.length < pids.length) {
      agentTruncated = true
    }

    const unitMemory = parseUnitMemory(opts.proc.readCgroupMemory(showRow.controlGroup))
    const unitCpu = unitCpuMetric(
      `${unit}:${showRow.invocationId}`,
      showRow.controlGroup,
      opts.proc,
      opts.unitCpuPrev,
    )

    truncated ||= agentTruncated
    pending.push({
      agentId,
      unit,
      show: showRow,
      block: {
        agentId,
        unit,
        invocationId: showRow.invocationId,
        processes,
        processTotalRss:
          agentTruncated || processes.some((row) => row.rss.value === undefined)
            ? metricUnavail(agentTruncated ? "truncated" : "gone")
            : metricOk(processes.reduce((sum, row) => sum + (row.rss.value ?? 0), 0)),
        unitMemory,
        unitCpu,
        truncated: agentTruncated,
      },
    })
  }

  const verifyUnits = pending.map((p) => p.unit)
  const verifyMs = remainingMs(deadlineAt)
  if (verifyMs <= 0) return timeoutAgents(capped, opts.unitForAgent, true)
  const show2 =
    verifyUnits.length > 0
      ? await opts.showUnits(verifyUnits, Math.min(400, verifyMs))
      : new Map<string, UnitShowRow>()

  if (remainingMs(deadlineAt) <= 0) return timeoutAgents(capped, opts.unitForAgent, true)

  for (const p of pending) {
    const verifyRow = show2.get(p.unit)
    if (
      verifyRow === undefined ||
      verifyRow.invocationId !== p.show.invocationId ||
      verifyRow.controlGroup !== p.show.controlGroup ||
      verifyRow.mainPid !== p.show.mainPid
    ) {
      agents.push(unavailAgent(p.agentId, p.unit, "unverified"))
      continue
    }
    const own2 = opts.verifyOwnership(p.agentId, verifyRow, true)
    if (!own2.ok) {
      agents.push(unavailAgent(p.agentId, p.unit, own2.reason))
      continue
    }
    agents.push({
      ...p.block,
      providerStatus: "ok",
      invocationId: own2.invocationId ?? p.block.invocationId,
    })
  }

  prunePrevTicks(opts.prevTicks, liveTickKeys)
  const activeUnits = new Set(pending.map((p) => `${p.unit}:${p.show.invocationId}`))
  for (const key of opts.unitCpuPrev.keys()) {
    if (!activeUnits.has(key)) opts.unitCpuPrev.delete(key)
  }

  return { sampledAt: Date.now(), agents, truncated }
}

/** A systemd timeout keeps all rows unavailable, even when sampling began. */
export async function collectAgentsProcessMetrics(opts: ProcessMetricsEngineOpts) {
  try {
    return await collectWithinDeadline(opts)
  } catch (error) {
    if (!(error instanceof UnitShowTimeout)) throw error
    return timeoutAgents(opts.agentIds.slice(0, PROCESS_DIAG_LIMITS.maxAgents), opts.unitForAgent)
  }
}

function unavailAgent(agentId: string, unit: string, reason: MetricReason): AgentProcessBlock {
  return {
    agentId,
    providerStatus: "unavailable",
    providerReason: reason,
    unit,
    processes: [],
    truncated: false,
  }
}

function timeoutAgents(
  agentIds: string[],
  unitForAgent: (id: string) => string,
  truncated = false,
): { sampledAt: number; agents: AgentProcessBlock[]; truncated: boolean } {
  return {
    sampledAt: Date.now(),
    agents: agentIds.map((id) => ({ ...unavailAgent(id, unitForAgent(id), "timeout"), truncated })),
    truncated,
  }
}

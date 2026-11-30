/**
 * Pure helpers for GET /api/diag/processes UI (format, tree, staleness).
 */

import type {
  AgentProcessBlock,
  DiagProcessesResponse,
  ProcessRow,
  ScalarMetric,
} from "@drive-coding/core"
import { PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import type { MessageKey } from "@drive-coding/core/i18n"

export type ProcessTreeNode = {
  row: ProcessRow
  children: ProcessTreeNode[]
}

/** Parent links only when PPID exists in the same agent sample. */
export function buildProcessTree(processes: ProcessRow[]): ProcessTreeNode[] {
  const pidSet = new Set(processes.map((p) => p.pid))
  const childMap = new Map<number, ProcessRow[]>()
  const roots: ProcessRow[] = []

  for (const row of processes) {
    if (row.ppid > 0 && pidSet.has(row.ppid)) {
      const bucket = childMap.get(row.ppid) ?? []
      bucket.push(row)
      childMap.set(row.ppid, bucket)
    } else {
      roots.push(row)
    }
  }

  const sortPid = (a: ProcessRow, b: ProcessRow) => a.pid - b.pid

  function toNode(row: ProcessRow): ProcessTreeNode {
    const kids = (childMap.get(row.pid) ?? []).slice().sort(sortPid)
    return { row, children: kids.map(toNode) }
  }

  return roots.slice().sort(sortPid).map(toNode)
}

export function agentBlockMap(diag: DiagProcessesResponse | null): Map<string, AgentProcessBlock> {
  const m = new Map<string, AgentProcessBlock>()
  if (!diag) return m
  for (const block of diag.agents) m.set(block.agentId, block)
  return m
}

/** Listed agent with no metrics block after a successful diag fetch (not warming). */
export function isAgentMetricsMissing(
  agentId: string,
  diag: DiagProcessesResponse | null,
  diagLoaded: boolean,
): boolean {
  if (!diagLoaded || diag === null) return false
  return !diag.agents.some((block) => block.agentId === agentId)
}

/** Sample is stale when older than coalescing interval + one poll slack. */
export function isDiagSampleStale(
  sampledAtMs: number,
  nowMs: number,
  pollIntervalMs: number,
): boolean {
  const budget =
    Math.max(pollIntervalMs, PROCESS_DIAG_LIMITS.sampleIntervalMs) +
    PROCESS_DIAG_LIMITS.sampleIntervalMs
  return nowMs - sampledAtMs > budget
}

export function formatRssBytes(bytes: number | undefined): string | null {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${Math.round((10 * bytes) / 1024) / 10} KiB`
  if (bytes < 1024 ** 3) return `${Math.round((10 * bytes) / 1024 ** 2) / 10} MiB`
  return `${Math.round((10 * bytes) / 1024 ** 3) / 10} GiB`
}

export function formatCpuValue(metric: ScalarMetric): string | null {
  if (metric.status === "warming" || metric.status === "unavailable") return null
  if (metric.value === undefined) return null
  return `${metric.value}%`
}

export function metricReasonKey(reason: ScalarMetric["reason"]): MessageKey | null {
  if (!reason) return null
  const map: Record<NonNullable<ScalarMetric["reason"]>, MessageKey> = {
    timeout: "processMetrics.reason.timeout",
    unsupported: "processMetrics.reason.unsupported",
    gone: "processMetrics.reason.gone",
    limit: "processMetrics.reason.limit",
    unverified: "processMetrics.reason.unverified",
    truncated: "processMetrics.reason.truncated",
  }
  return map[reason] ?? null
}

export type ScalarDisplay =
  | { kind: "ok"; text: string }
  | { kind: "warming" }
  | { kind: "unavailable"; reasonKey: MessageKey | null }

export function displayCpuMetric(metric: ScalarMetric): ScalarDisplay {
  if (metric.status === "warming") return { kind: "warming" }
  if (metric.status === "unavailable") {
    return { kind: "unavailable", reasonKey: metricReasonKey(metric.reason) }
  }
  const text = formatCpuValue(metric)
  if (text === null) return { kind: "unavailable", reasonKey: null }
  return { kind: "ok", text }
}

export function displayRssMetric(metric: ScalarMetric): ScalarDisplay {
  if (metric.status === "warming") return { kind: "warming" }
  if (metric.status === "unavailable") {
    return { kind: "unavailable", reasonKey: metricReasonKey(metric.reason) }
  }
  const text = formatRssBytes(metric.value)
  if (!text) return { kind: "unavailable", reasonKey: null }
  return { kind: "ok", text }
}
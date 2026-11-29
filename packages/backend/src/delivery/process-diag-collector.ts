import { performance } from "node:perf_hooks"
import { callLauncherMetrics, type MetricsRequest } from "@drive-coding/agent-runtime/client"
import {
  type AgentProcessBlock,
  type BackendProcessBlock,
  type DiagProcessesResponse,
  type MetricReason,
  PROCESS_DIAG_LIMITS,
} from "@drive-coding/core"
import { collectLocalProcessMetrics } from "../adapters/process-metrics-local-collect.js"
import { isSplitAgentDeployment } from "../split-child-url.js"

type Deps = {
  listAgentIds: () => string[]
  env: NodeJS.ProcessEnv
}

let lastSample: { at: number; body: DiagProcessesResponse } | undefined
let inFlight: Promise<DiagProcessesResponse> | undefined

const bePrev = { userUs: 0, sysUs: 0, wallMs: 0, primed: false }

function sampleBackend(): BackendProcessBlock {
  const mem = process.memoryUsage()
  const cpu = process.cpuUsage()
  const wallMs = performance.now()
  let cpuMetric: BackendProcessBlock["cpu"]
  if (!bePrev.primed) {
    bePrev.userUs = cpu.user
    bePrev.sysUs = cpu.system
    bePrev.wallMs = wallMs
    bePrev.primed = true
    cpuMetric = { status: "warming" }
  } else {
    const dUs = cpu.user + cpu.system - (bePrev.userUs + bePrev.sysUs)
    const dSec = (wallMs - bePrev.wallMs) / 1000
    bePrev.userUs = cpu.user
    bePrev.sysUs = cpu.system
    bePrev.wallMs = wallMs
    const pct = dSec > 0 ? Math.round(((100 * (dUs / 1e6)) / dSec) * 10) / 10 : undefined
    cpuMetric = pct === undefined ? { status: "warming" } : { status: "ok", value: pct }
  }
  return {
    pid: process.pid,
    rss: { status: "ok", value: mem.rss },
    cpu: cpuMetric,
  }
}

async function collectOnce(deps: Deps): Promise<DiagProcessesResponse> {
  const started = performance.now()
  const split = isSplitAgentDeployment(deps.env)
  const activeIds = deps.listAgentIds()
  const liveIds = activeIds.slice(0, PROCESS_DIAG_LIMITS.maxAgents)

  const backendSampledAt = Date.now()
  const backend = sampleBackend()

  let sampledAt = backendSampledAt
  let agents: AgentProcessBlock[] = []
  let launcherAvailable = !split
  let truncated = liveIds.length < activeIds.length
  let collectReason: MetricReason | undefined

  const remainingMs = () =>
    Math.max(0, Math.floor(PROCESS_DIAG_LIMITS.collectDeadlineMs - (performance.now() - started)))

  if (split) {
    const socket = deps.env.AGENT_LAUNCHER_SOCKET?.trim()
    if (socket && remainingMs() > 0) {
      const req: MetricsRequest = { op: "metrics", agentIds: liveIds }
      const remote = await callLauncherMetrics(socket, req, {
        deadlineMs: remainingMs(),
      })
      if (remote.ok) {
        sampledAt = remote.sampledAt
        agents = remote.agents
        truncated = truncated || remote.truncated
        launcherAvailable = true
      } else {
        launcherAvailable = false
        collectReason =
          remote.error === "timeout" || remote.error === "limit" ? remote.error : "unsupported"
        agents = unavailable(liveIds, collectReason)
      }
    } else {
      launcherAvailable = false
      collectReason = "timeout"
      agents = unavailable(liveIds, collectReason)
    }
  } else {
    const local = await collectLocalProcessMetrics(liveIds, remainingMs())
    sampledAt = local.sampledAt
    agents = local.agents
    truncated = truncated || local.truncated
    if (remainingMs() <= 0) collectReason = "timeout"
  }

  return {
    sampledAt,
    backendSampledAt,
    source: split ? "split" : "local",
    launcherAvailable,
    truncated,
    ...(collectReason !== undefined ? { collectReason } : {}),
    backend,
    agents,
  }
}

function unavailable(ids: string[], reason: MetricReason): AgentProcessBlock[] {
  return ids.map((agentId) => ({
    agentId,
    providerStatus: "unavailable",
    providerReason: reason,
    processes: [],
    truncated: false,
  }))
}

export async function getProcessDiag(deps: Deps): Promise<DiagProcessesResponse> {
  const now = Date.now()
  if (lastSample && now - lastSample.at < PROCESS_DIAG_LIMITS.sampleIntervalMs) {
    return lastSample.body
  }
  if (inFlight) return inFlight

  const sampling = collectOnce(deps)
    .then((body) => {
      lastSample = { at: Date.now(), body }
      return body
    })
    .finally(() => {
      inFlight = undefined
    })
  inFlight = sampling
  return sampling
}

/** Test helper — reset cache/coalescing between cases. */
export function resetProcessDiagCacheForTests(): void {
  lastSample = undefined
  inFlight = undefined
  bePrev.primed = false
}

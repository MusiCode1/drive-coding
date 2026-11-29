import { performance } from "node:perf_hooks"
import { callLauncherMetrics, type MetricsRequest } from "@drive-coding/agent-runtime/client"
import type { AgentRegistry } from "@drive-coding/core"
import {
  type AgentProcessBlock,
  type BackendProcessBlock,
  type DiagProcessesResponse,
  type MetricReason,
  PROCESS_DIAG_LIMITS,
} from "@drive-coding/core"
import { collectLocalProcessMetrics } from "../adapters/process-metrics-local-collect.js"
import { isSplitAgentDeployment } from "../split-child-url.js"

type RuntimeInfo = {
  pid: number | null
} | null

type Deps = {
  registry: AgentRegistry
  getRuntimeInfo: (id: string) => RuntimeInfo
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

async function withCollectDeadline<T>(fn: () => Promise<T>, onTimeout: () => T): Promise<T> {
  const deadline = PROCESS_DIAG_LIMITS.collectDeadlineMs
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), deadline)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function collectOnce(deps: Deps): Promise<DiagProcessesResponse> {
  const started = performance.now()
  const split = isSplitAgentDeployment(deps.env)
  const all = await deps.registry.list()
  const activeIds = all.map((a) => a.id).filter((id) => deps.getRuntimeInfo(id) != null)
  const liveIds = activeIds.slice(0, PROCESS_DIAG_LIMITS.maxAgents)

  const backendSampledAt = Date.now()
  const backend = sampleBackend()

  let agents: AgentProcessBlock[] = []
  let launcherAvailable = !split
  let truncated = liveIds.length < activeIds.length
  let collectReason: MetricReason | undefined

  const remainingMs = () =>
    Math.max(0, PROCESS_DIAG_LIMITS.collectDeadlineMs - (performance.now() - started))

  if (split) {
    const socket = deps.env.AGENT_LAUNCHER_SOCKET?.trim()
    if (socket && remainingMs() > 0) {
      const req: MetricsRequest = { op: "metrics", agentIds: liveIds }
      const remote = await callLauncherMetrics(socket, req, {
        deadlineMs: remainingMs(),
      })
      if (remote.ok) {
        agents = remote.agents
        truncated = truncated || remote.truncated
        launcherAvailable = true
      } else {
        launcherAvailable = false
        collectReason =
          remote.error === "timeout" || remote.error === "limit" ? remote.error : "unsupported"
        agents = liveIds.map((agentId) => ({
          agentId,
          providerStatus: "unavailable" as const,
          providerReason: collectReason,
          processes: [],
          truncated: false,
        }))
      }
    } else {
      launcherAvailable = false
      collectReason = "timeout"
    }
  } else {
    const local = await collectLocalProcessMetrics(liveIds, remainingMs())
    agents = local.agents
    truncated = truncated || local.truncated
    if (remainingMs() <= 0) collectReason = "timeout"
  }

  const sampledAt = Date.now()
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

function staleBody(reason: MetricReason): DiagProcessesResponse | undefined {
  if (lastSample === undefined) return undefined
  return { ...lastSample.body, stale: true, collectReason: reason }
}

export async function getProcessDiag(deps: Deps): Promise<DiagProcessesResponse> {
  const now = Date.now()
  if (lastSample && now - lastSample.at < PROCESS_DIAG_LIMITS.sampleIntervalMs) {
    return lastSample.body
  }
  if (inFlight) return inFlight

  const sampling = withCollectDeadline<DiagProcessesResponse>(
    () => collectOnce(deps),
    () => {
      const stale = staleBody("timeout")
      if (stale !== undefined) return stale
      return {
        sampledAt: Date.now(),
        backendSampledAt: Date.now(),
        source: isSplitAgentDeployment(deps.env) ? "split" : "local",
        launcherAvailable: false,
        truncated: false,
        collectReason: "timeout",
        backend: sampleBackend(),
        agents: [],
      }
    },
  )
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

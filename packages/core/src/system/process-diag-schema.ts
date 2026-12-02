/**
 * Shared contract for GET /api/diag/processes (BE ↔ FE ↔ launcher metrics RPC).
 */

import { type } from "arktype"

export const MetricStatus = type("'ok' | 'warming' | 'unavailable'")
export type MetricStatus = typeof MetricStatus.infer

export const MetricReason = type(
  "'timeout' | 'unsupported' | 'gone' | 'limit' | 'unverified' | 'truncated' | undefined",
)
export type MetricReason = typeof MetricReason.infer

export const ScalarMetric = type({
  "value?": "number",
  status: MetricStatus,
  "reason?": MetricReason,
})
export type ScalarMetric = typeof ScalarMetric.infer

export const ProcessRow = type({
  pid: "number.integer>0",
  ppid: "number.integer>=0",
  name: "string",
  envLabel: "string",
  rss: ScalarMetric,
  cpu: ScalarMetric,
  "truncated?": "true",
})
export type ProcessRow = typeof ProcessRow.infer

export const AgentProcessBlock = type({
  agentId: "string",
  providerStatus: MetricStatus,
  "providerReason?": MetricReason,
  "unit?": "string",
  "invocationId?": "string",
  processes: ProcessRow.array(),
  "processTotalRss?": ScalarMetric,
  "unitCpu?": ScalarMetric,
  "unitMemory?": ScalarMetric,
  truncated: "boolean",
})
export type AgentProcessBlock = typeof AgentProcessBlock.infer

export const BackendProcessBlock = type({
  pid: "number.integer>0",
  rss: ScalarMetric,
  cpu: ScalarMetric,
})
export type BackendProcessBlock = typeof BackendProcessBlock.infer

export const DiagProcessesResponse = type({
  sampledAt: "number",
  backendSampledAt: "number",
  source: "'local' | 'split'",
  launcherAvailable: "boolean",
  truncated: "boolean",
  "stale?": "boolean",
  "collectReason?": MetricReason,
  backend: BackendProcessBlock,
  agents: AgentProcessBlock.array(),
})
export type DiagProcessesResponse = typeof DiagProcessesResponse.infer

export const PROCESS_DIAG_LIMITS = {
  maxAgents: 32,
  maxProcessesPerAgent: 128,
  maxProcessesTotal: 512,
  responseWireBytes: 256 * 1024,
  sampleIntervalMs: 2000,
  collectDeadlineMs: 500,
} as const

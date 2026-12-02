import { AgentProcessBlock, DiagProcessesResponse, PROCESS_DIAG_LIMITS } from "@drive-coding/core"
import { type } from "arktype"
import { REQUEST_BYTE_CAP } from "../host/launcher-control-schemas.js"
import { CANONICAL_AGENT_UUID } from "./launch-credential.js"

export const METRICS_REQUEST_BYTE_CAP = Math.min(8 * 1024, REQUEST_BYTE_CAP)
export const METRICS_RESPONSE_BYTE_CAP = PROCESS_DIAG_LIMITS.responseWireBytes

const MetricsRequestSchema = type({
  op: "'metrics'",
  agentIds: "string[]",
})

export type MetricsRequest = typeof MetricsRequestSchema.infer

export function parseMetricsRequest(raw: unknown): MetricsRequest | { error: string } {
  if (typeof raw !== "object" || raw === null) return { error: "invalid request" }
  const o = raw as Record<string, unknown>
  const allowed = new Set(["op", "agentIds"])
  if (Object.keys(o).some((k) => !allowed.has(k))) return { error: "unknown fields" }
  const parsed = MetricsRequestSchema(o)
  if (parsed instanceof type.errors) return { error: "invalid metrics request" }
  if (parsed.agentIds.length > 32) return { error: "invalid metrics request" }
  if (parsed.agentIds.some((id) => !CANONICAL_AGENT_UUID.test(id))) {
    return { error: "invalid metrics request" }
  }
  return parsed
}

const MetricsSuccess = type({
  ok: "true",
  sampledAt: "number>=0",
  agents: AgentProcessBlock.array(),
  truncated: "boolean",
})

export type MetricsResponse = typeof MetricsSuccess.infer | { ok: false; error: string }

export function parseMetricsResponse(line: string, byteLen: number): MetricsResponse {
  if (byteLen > METRICS_RESPONSE_BYTE_CAP) return { ok: false, error: "limit" }
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return { ok: false, error: "invalid JSON" }
  }
  if (
    typeof raw === "object" &&
    raw !== null &&
    "ok" in raw &&
    raw.ok === false &&
    "error" in raw &&
    typeof raw.error === "string"
  ) {
    return { ok: false, error: raw.error }
  }
  const parsed = MetricsSuccess(raw)
  if (parsed instanceof type.errors) return { ok: false, error: "invalid response shape" }
  if (
    parsed.agents.length > PROCESS_DIAG_LIMITS.maxAgents ||
    parsed.agents.some((a) => a.processes.length > PROCESS_DIAG_LIMITS.maxProcessesPerAgent) ||
    parsed.agents.reduce((sum, a) => sum + a.processes.length, 0) >
      PROCESS_DIAG_LIMITS.maxProcessesTotal
  )
    return { ok: false, error: "limit" }
  return parsed
}

export function encodeMetricsRequest(req: MetricsRequest): string {
  return `${JSON.stringify(req)}\n`
}

/** Validates a combined BE response fragment before returning to clients. */
export function assertDiagProcessesResponse(body: unknown): DiagProcessesResponse {
  const out = DiagProcessesResponse(body)
  if (out instanceof type.errors) throw new Error(`invalid process diag: ${out.summary}`)
  return out
}

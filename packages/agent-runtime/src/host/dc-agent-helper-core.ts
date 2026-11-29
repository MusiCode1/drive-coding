import { existsSync } from "node:fs"
import { join } from "node:path"
import { type } from "arktype"
import { CANONICAL_AGENT_UUID } from "../client/launch-credential.js"

const INVOCATION = /^[0-9a-f]{32}$/i

const StartSchema = type({
  action: "'start'",
  agentId: "string.uuid",
})

const StopSchema = type({
  action: "'stop'",
  agentId: "string.uuid",
  invocationId: "string",
})

export type HelperDeps = {
  systemctlShow: (unit: string, prop: string) => string | "error"
  systemctlStart: (unit: string) => boolean
  systemctlStop: (unit: string) => boolean
  credRoot: string
  lockDir: string
  flockRun: (lockFile: string, fn: () => HelperResponse) => HelperResponse
}

export type HelperResponse = { ok: true; invocationId: string } | { ok: false; error: string }

export function canonicalUuid(agentId: string): string | undefined {
  return CANONICAL_AGENT_UUID.test(agentId) ? agentId : undefined
}

function canonicalInvocation(id: string): string | undefined {
  const trimmed = id.replace(/-/g, "").trim()
  if (!INVOCATION.test(trimmed)) return undefined
  return trimmed.toLowerCase()
}

function unitName(agentId: string): string {
  return `dc-agent@${agentId}.service`
}

function reject(extraKeys: string[]): HelperResponse | undefined {
  if (extraKeys.length > 0) return { ok: false, error: "unknown fields" }
  return undefined
}

export function parseHelperRequestLine(line: string): unknown {
  const trimmed = line.trim()
  if (trimmed.length === 0 || trimmed.length > 4096) {
    throw new Error("request size")
  }
  return JSON.parse(trimmed)
}

export function handleHelperRequest(raw: unknown, deps: HelperDeps): HelperResponse {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "invalid request" }
  const o = raw as Record<string, unknown>
  const action = o.action
  if (action === "start") {
    const keys = Object.keys(o).filter((k) => k !== "action" && k !== "agentId")
    const unknown = reject(keys)
    if (unknown) return unknown
    const parsed = StartSchema(o)
    if (parsed instanceof type.errors) return { ok: false, error: "invalid start request" }
    const agentId = canonicalUuid(parsed.agentId)
    if (agentId === undefined) return { ok: false, error: "invalid agent id" }
    const lockFile = join(deps.lockDir, `${agentId}.lock`)
    return deps.flockRun(lockFile, () => handleStart(agentId, deps))
  }
  if (action === "stop") {
    const keys = Object.keys(o).filter((k) => !["action", "agentId", "invocationId"].includes(k))
    const unknown = reject(keys)
    if (unknown) return unknown
    const parsed = StopSchema(o)
    if (parsed instanceof type.errors) return { ok: false, error: "invalid stop request" }
    const agentId = canonicalUuid(parsed.agentId)
    const invocationId = canonicalInvocation(parsed.invocationId)
    if (agentId === undefined || invocationId === undefined) {
      return { ok: false, error: "invalid stop identifiers" }
    }
    const lockFile = join(deps.lockDir, `${agentId}.lock`)
    return deps.flockRun(lockFile, () => handleStop(agentId, invocationId, deps))
  }
  return { ok: false, error: "unknown action" }
}

function handleStart(agentId: string, deps: HelperDeps): HelperResponse {
  const unit = unitName(agentId)
  const state = deps.systemctlShow(unit, "ActiveState")
  if (state === "error") return { ok: false, error: "unit state unavailable" }
  if (state === "active" || state === "activating") {
    return { ok: false, error: "unit already active" }
  }
  if (state !== "inactive" && state !== "failed") {
    return { ok: false, error: "unit not startable" }
  }
  const credPath = join(deps.credRoot, `${agentId}.json`)
  if (!existsSync(credPath)) return { ok: false, error: "missing credential file" }
  if (!deps.systemctlStart(unit)) return { ok: false, error: "systemctl start failed" }
  const newId = deps.systemctlShow(unit, "InvocationID")
  if (newId === "error" || newId === "") return { ok: false, error: "invocation unreadable" }
  const canon = canonicalInvocation(newId)
  if (canon === undefined) return { ok: false, error: "invocation unreadable" }
  return { ok: true, invocationId: canon }
}

function handleStop(agentId: string, invocationId: string, deps: HelperDeps): HelperResponse {
  const unit = unitName(agentId)
  const state = deps.systemctlShow(unit, "ActiveState")
  if (state === "error") return { ok: false, error: "unit state unavailable" }
  if (state === "inactive" || state === "failed") return { ok: true, invocationId }
  const active = deps.systemctlShow(unit, "InvocationID")
  if (active === "error") return { ok: false, error: "unit state unavailable" }
  const activeCanon = canonicalInvocation(active)
  if (activeCanon === undefined || activeCanon !== invocationId) {
    return { ok: false, error: "invocation mismatch" }
  }
  if (!deps.systemctlStop(unit)) return { ok: false, error: "systemctl stop failed" }
  return { ok: true, invocationId }
}

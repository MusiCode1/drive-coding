import { realpathSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { CLI_KINDS } from "@drive-coding/core"
import { type } from "arktype"
import {
  CANONICAL_AGENT_UUID,
  CREDENTIAL_FORWARDED_ENV,
  LaunchCredentialSchema,
  scrubCredentialForwardedEnv,
  TEMPLATE_PROTECTED_ENV_KEYS,
} from "../client/launch-credential.js"
import { encodeSidecarAgentEnv, SIDECAR_LAUNCH_ENV_LIMIT } from "../sidecar-agent-env.js"

export const REQUEST_BYTE_CAP = 64 * 1024

const PingSchema = type({ op: "'ping'" })

const StopSchema = type({
  op: "'stop'",
  agentId: CANONICAL_AGENT_UUID,
})

const LaunchFields = type({
  op: "'launch'",
  agentId: CANONICAL_AGENT_UUID,
  cliKind: "string >= 1",
  cwd: "string >= 1",
  "modelOverride?": "string | null",
  "intent?": "'attachOnly'",
  "agentEnv?": { "[string]": "string" },
})

export type ParsedControl =
  | { op: "ping" }
  | { op: "stop"; agentId: string }
  | ({ op: "launch" } & typeof LaunchCredentialSchema.infer)

const launchKeys = new Set([
  "op",
  "agentId",
  "cliKind",
  "cwd",
  "modelOverride",
  "intent",
  "agentEnv",
])

export function parseControlRequest(raw: unknown): ParsedControl | { error: string } {
  if (typeof raw !== "object" || raw === null) return { error: "invalid request" }
  const o = raw as Record<string, unknown>
  const op = o.op
  if (op === "ping") {
    if (Object.keys(o).length !== 1) return { error: "unknown fields" }
    const p = PingSchema(o)
    if (p instanceof type.errors) return { error: "invalid ping" }
    return { op: "ping" }
  }
  if (op === "stop") {
    const extra = Object.keys(o).filter((k) => k !== "op" && k !== "agentId")
    if (extra.length > 0) return { error: "unknown fields" }
    const p = StopSchema(o)
    if (p instanceof type.errors) return { error: "invalid stop" }
    return { op: "stop", agentId: p.agentId }
  }
  if (op === "launch") {
    const extra = Object.keys(o).filter((k) => !launchKeys.has(k))
    if (extra.length > 0) return { error: "unknown fields" }
    if ("forwardedEnv" in o) return { error: "forwarded env not accepted" }
    const p = LaunchFields(o)
    if (p instanceof type.errors) return { error: "invalid launch" }
    const cliOk = (CLI_KINDS as readonly string[]).includes(p.cliKind)
    if (!cliOk) return { error: "unsupported cli" }
    const { op: _op, ...parameters } = p
    const cred = LaunchCredentialSchema(parameters)
    if (cred instanceof type.errors) return { error: "invalid launch credential" }
    return {
      op: "launch",
      agentId: cred.agentId,
      cliKind: cred.cliKind,
      cwd: cred.cwd,
      modelOverride: cred.modelOverride,
      intent: cred.intent,
      agentEnv: cred.agentEnv,
    }
  }
  return { error: "unknown op" }
}

export function buildSpawnerForwardedEnv(
  env: NodeJS.ProcessEnv,
): Record<string, string> | undefined {
  const forwarded: Record<string, string> = {}
  for (const key of CREDENTIAL_FORWARDED_ENV) {
    const value = env[key]
    if (value !== undefined) forwarded[key] = value
  }
  try {
    return scrubCredentialForwardedEnv(forwarded)
  } catch {
    return undefined
  }
}

export function assertCwdUnderRoots(cwd: string, roots: readonly string[]): string | undefined {
  if (!isAbsolute(cwd)) return "cwd must be absolute"
  let real: string
  try {
    real = realpathSync(cwd)
  } catch {
    return "cwd not found"
  }
  for (const root of roots) {
    let rootReal: string
    try {
      rootReal = realpathSync(root)
    } catch {
      continue
    }
    if (real === rootReal || real.startsWith(`${rootReal}/`)) return undefined
  }
  return "cwd outside allowed roots"
}

export function assertAgentEnvSize(
  agentEnv: Record<string, string> | undefined,
): string | undefined {
  if (agentEnv === undefined) return undefined
  const size = encodeSidecarAgentEnv(agentEnv).length
  if (size > SIDECAR_LAUNCH_ENV_LIMIT) return "agent env too large"
  for (const key of Object.keys(agentEnv)) {
    if (TEMPLATE_PROTECTED_ENV_KEYS.has(key)) {
      return "protected env key in agentEnv"
    }
  }
  return undefined
}

export function launchRootsFromEnv(env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = []
  const configured = env.DC_LAUNCHER_CWD_ROOTS
  if (configured !== undefined && configured !== "") {
    for (const part of configured.split(":")) {
      if (part) roots.push(part)
    }
  }
  return roots.map((r) => resolve(r))
}

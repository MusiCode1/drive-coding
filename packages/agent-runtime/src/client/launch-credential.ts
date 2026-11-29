import { type } from "arktype"

/** Keys the systemd template fixes for the dc identity — never taken from credential. */
export const TEMPLATE_PROTECTED_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
])

export const CANONICAL_AGENT_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** Identity-independent env forwarded inside the launch credential (split mode). */
export const CREDENTIAL_FORWARDED_ENV = [
  "CLI_SPECS_FILE",
  "CLI_SPECS_JSON",
  "OPENCODE_BIN",
  "OPENCODE_ARGS",
  "LOG_LEVEL",
  "LOG_NS",
  "LOG_FORMAT",
] as const

export const LaunchCredentialSchema = type({
  "+": "reject",
  agentId: CANONICAL_AGENT_UUID,
  cliKind: "string >= 1",
  cwd: "string >= 1",
  "modelOverride?": "string | null",
  "intent?": "'attachOnly'",
  "agentEnv?": { "[string]": "string" },
  "forwardedEnv?": { "[string]": "string" },
})

export type LaunchCredential = typeof LaunchCredentialSchema.infer

export function scrubCredentialForwardedEnv(
  forwarded: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (forwarded === undefined) return undefined
  const out: Record<string, string> = {}
  for (const key of CREDENTIAL_FORWARDED_ENV) {
    const value = forwarded[key]
    if (value !== undefined) out[key] = value
  }
  for (const key of Object.keys(forwarded)) {
    if (TEMPLATE_PROTECTED_ENV_KEYS.has(key)) {
      throw new Error(`credential must not override template env key: ${key}`)
    }
  }
  return out
}

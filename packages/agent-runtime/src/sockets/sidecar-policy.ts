import { configDefault } from "@drive-coding/core/config/specs"
import { createLogger } from "@drive-coding/core/log"
import { deploymentDir } from "./deployment-dir.js"

const log = createLogger("backend.acp.sidecar")

/** cliKinds that can currently be hosted in a sidecar. See connect-via-sidecar header. */
export const SIDECAR_CAPABLE = new Set(["cursor", "opencode", "gemini", "claude", "codex"])

/**
 * Which cliKinds should go through a sidecar, from `AGENT_SIDECAR`.
 *
 * Unknown or in-process-only kinds are dropped with a warning rather than
 * silently ignored — a typo here would otherwise look like the feature simply
 * not working.
 */
export function sidecarKinds(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = env.AGENT_SIDECAR
  if (raw === undefined || raw.trim() === "") return new Set()
  const out = new Set<string>()
  for (const part of raw.split(",")) {
    const kind = part.trim()
    if (kind === "") continue
    if (!SIDECAR_CAPABLE.has(kind)) {
      log.warn(
        { kind },
        "AGENT_SIDECAR lists a cliKind that cannot be hosted in a sidecar — ignored",
      )
      continue
    }
    out.add(kind)
  }
  return out
}

/** This deployment's directory — sockets, meta and snapshot all live in it. */
export function socketDirForEnv(
  env: NodeJS.ProcessEnv = process.env,
  stateDirFallback?: () => string,
  fallbackPort: number = configDefault("port"),
): string {
  return deploymentDir(env, fallbackPort, stateDirFallback)
}

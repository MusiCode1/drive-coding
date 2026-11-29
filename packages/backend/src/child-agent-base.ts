/**
 * child-agent-base.ts — single source for URLs children use to reach this backend (M2).
 *
 * Embedded mode keeps loopback from listen. Split mode requires an explicit
 * AGENT_CHILD_BASE_URL that is not loopback — checked wherever child-facing output
 * is built.
 */

import { loopbackBaseUrl, type UrlConfig } from "./delivery/public-url.js"
import { isSplitAgentDeployment, splitChildBaseUrl } from "./split-child-url.js"

export type { UrlConfig }
export { isSplitAgentDeployment }

const LOOPBACK_IN_CHILD_OUTPUT = /(?:^|\/\/)(?:127\.0\.0\.1|localhost)(?::|\/|$)/i

/** Policy gate: child-facing strings must not contain loopback hosts in split mode. */
export function assertNoLoopbackInChildOutput(
  value: string,
  label: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isSplitAgentDeployment(env)) return
  if (LOOPBACK_IN_CHILD_OUTPUT.test(value)) {
    throw new Error(`${label} must not contain loopback in split deployment: ${value}`)
  }
}

/**
 * Base URL injected into child env, MCP wiring, prompts, and surface text.
 */
export function resolveChildAgentBaseUrl(
  urlConfig: UrlConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return splitChildBaseUrl(env) ?? loopbackBaseUrl(urlConfig).replace(/\/$/, "")
}

export function buildChildBaseEnvFromConfig(
  urlConfig: UrlConfig,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const base = resolveChildAgentBaseUrl(urlConfig, env)
  return {
    DRIVE_CODING_BASE: base,
    DC_BASE: base,
  }
}

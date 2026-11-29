import { readFileSync } from "node:fs"
import { join } from "node:path"
import { type } from "arktype"
import {
  LaunchCredentialSchema,
  scrubCredentialForwardedEnv,
  TEMPLATE_PROTECTED_ENV_KEYS,
} from "../client/launch-credential.js"
import { agentSocketPath } from "../sockets/agent-sockets.js"
import type { Args } from "./bin/agent-sidecar.js"

function readCredentialFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"))
}

/** Parse launch when argv is only the agent UUID (systemd template). */
export function parseSidecarFromCredential(
  agentId: string,
  env: NodeJS.ProcessEnv,
): Args {
  const credDir = env.CREDENTIALS_DIRECTORY
  const fromSystemd =
    credDir !== undefined && credDir !== ""
      ? join(credDir, "agent-launch")
      : env.AGENT_LAUNCH_CREDENTIAL
  if (fromSystemd === undefined || fromSystemd === "") {
    throw new Error("agent-sidecar: missing launch credential path")
  }
  const raw = readCredentialFile(fromSystemd)
  const parsed = LaunchCredentialSchema(raw)
  if (parsed instanceof type.errors) {
    throw new Error("agent-sidecar: invalid credential")
  }
  if (parsed.agentId !== agentId) {
    throw new Error("agent-sidecar: credential agentId does not match unit")
  }
  const deploymentDir = env.DC_DEPLOYMENT_DIR
  if (deploymentDir === undefined || deploymentDir === "") {
    throw new Error("agent-sidecar: DC_DEPLOYMENT_DIR is required")
  }
  for (const key of TEMPLATE_PROTECTED_ENV_KEYS) {
    const override = parsed.agentEnv?.[key]
    if (override !== undefined) {
      throw new Error(`agent-sidecar: credential must not override ${key}`)
    }
  }
  return {
    agentId: parsed.agentId,
    cliKind: parsed.cliKind,
    cwd: parsed.cwd,
    socket: agentSocketPath(deploymentDir, parsed.agentId),
    modelOverride: parsed.modelOverride ?? null,
    mode: undefined,
    agentEnv: parsed.agentEnv,
    forwardedEnv: scrubCredentialForwardedEnv(parsed.forwardedEnv),
    sharedSocket: true,
  }
}

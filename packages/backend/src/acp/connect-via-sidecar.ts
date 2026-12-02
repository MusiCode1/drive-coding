/**
 * connect-via-sidecar.ts — the sidecar branch of the connection registry.
 *
 * Kept out of `connection-registry.ts` so the routing decision there stays one
 * expression: everything about launching, waiting and socket paths lives in
 * agent-runtime; this file only marries that to `connectSidecar` from provider.
 */

import {
  type LaunchOpts,
  launchOrAttachAgent,
  RestoreSidecarGone,
} from "@drive-coding/agent-runtime/client"
import {
  ensureDeploymentDir,
  probeAgentSocket,
  socketDirForEnv,
} from "@drive-coding/agent-runtime/sockets"
import { createLogger } from "@drive-coding/core/log"
import type { ConnectOpts, ProviderConnection } from "@drive-coding/provider/connection"
import { connectSidecar } from "@drive-coding/provider/connection"
import type { SpawnBridgeInput } from "@drive-coding/provider/spawn"
import { getStateDir } from "../paths.js"

export { RestoreSidecarGone } from "@drive-coding/agent-runtime/client"
export { SIDECAR_CAPABLE, sidecarKinds, socketDirForEnv } from "@drive-coding/agent-runtime/sockets"

const log = createLogger("backend.acp.sidecar")

/** How long to wait for a freshly launched sidecar to bind and answer. */
const READY_TIMEOUT_MS = 30_000
const READY_POLL_MS = 200

export type SidecarConnectOpts = ConnectOpts & Pick<LaunchOpts, "intent">

/**
 * Launch (or attach to) the agent's sidecar and return a ProviderConnection.
 */
export async function connectViaSidecar(
  agentId: string,
  cliKind: SpawnBridgeInput["cliKind"],
  opts: SidecarConnectOpts,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProviderConnection> {
  const socketDir = ensureDeploymentDir(socketDirForEnv(env, getStateDir))
  const launched = await launchOrAttachAgent({
    agentId,
    cliKind,
    cwd: opts.cwd,
    modelOverride: opts.modelOverride ?? null,
    socketDir,
    env,
    agentEnv: opts.agentEnv,
    intent: opts.intent,
  })
  if (launched.kind === "gone") throw new RestoreSidecarGone()
  if (launched.kind === "failed") {
    throw new Error(`sidecar launch failed for ${agentId}: ${launched.reason}`)
  }

  let sidecarPid: number | null = null
  if (launched.kind === "attached") {
    const pid = launched.probe.state === "alive" ? launched.probe.info?.pid : undefined
    sidecarPid = typeof pid === "number" ? pid : null
  } else {
    const deadline = Date.now() + READY_TIMEOUT_MS
    for (;;) {
      const probe = await probeAgentSocket(launched.socket, 1000)
      if (probe.state === "alive") {
        const pid = probe.info?.pid
        sidecarPid = typeof pid === "number" ? pid : null
        break
      }
      if (Date.now() >= deadline) {
        throw new Error(`sidecar for ${agentId} did not become ready (last state: ${probe.state})`)
      }
      await new Promise((r) => setTimeout(r, READY_POLL_MS))
    }
  }

  log.info({ agentId, cliKind, how: launched.kind, sidecarPid }, "connected via sidecar")
  return connectSidecar({ socketPath: launched.socket, cliKind, sidecarPid })
}

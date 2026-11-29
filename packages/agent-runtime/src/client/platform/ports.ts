import type { SocketProbe } from "../../sockets/agent-sockets.js"

export type SidecarProbePort = {
  probe(socketPath: string): Promise<SocketProbe>
}

export type SidecarStartInput = {
  agentId: string
  interpreter: string
  argv: string[]
  env: NodeJS.ProcessEnv
  /** Base64 envelope for `DC_SIDECAR_AGENT_ENV`, if any. */
  agentEnvPayload: string | undefined
}

export type SidecarStartResult = { ok: true; unit: string | null } | { ok: false; reason: string }

export type SidecarProcessPort = {
  start(input: SidecarStartInput): SidecarStartResult
  stopUnit(agentId: string, env: NodeJS.ProcessEnv): boolean
}

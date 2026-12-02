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
  intent?: "attachOnly"
}

export type SidecarStartResult =
  | { ok: true; kind: "launched"; unit: string | null }
  | { ok: true; kind: "attached" }
  | { ok: true; kind: "gone" }
  | { ok: false; reason: string }

export type SidecarStartMaybeAsync = SidecarStartResult | Promise<SidecarStartResult>

export type SidecarProcessPort = {
  start(input: SidecarStartInput): SidecarStartMaybeAsync
  stopUnit(agentId: string, env: NodeJS.ProcessEnv): boolean | Promise<boolean>
}

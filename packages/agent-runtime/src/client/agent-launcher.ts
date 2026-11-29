/**
 * agent-launcher.ts — start a sidecar *outside* the backend's cgroup, or attach
 * to one that is already running.
 */

import { fileURLToPath } from "node:url"
import { createLogger } from "@drive-coding/core/log"
import { encodeSidecarAgentEnv, SIDECAR_LAUNCH_ENV_LIMIT } from "../sidecar-agent-env.js"
import { agentSocketPath, type SocketProbe } from "../sockets/agent-sockets.js"
import { routeLaunchAfterProbe } from "./launch-orchestration.js"
import { isRemoteLauncherEnv, resolveLaunchPorts } from "./launch-ports.js"
import { agentUnitName, FORWARDED_ENV, hasSystemdUser } from "./launcher-systemd.js"
import { createLocalProcessPort, localProbePort } from "./platform/local.js"
import type { SidecarProbePort, SidecarProcessPort } from "./platform/ports.js"

const log = createLogger("backend.agents.launcher")

export { agentUnitName, FORWARDED_ENV, hasSystemdUser }

/** Absolute path to the sidecar entry, next to this module and same extension. */
export function sidecarEntryPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AGENT_SIDECAR_ENTRY
  if (override !== undefined && override !== "") return override
  const self = fileURLToPath(import.meta.url)
  const ext = self.endsWith(".ts") ? ".ts" : ".js"
  const sep = self.includes("\\") ? "\\" : "/"
  return self.replace(
    /agent-runtime[/\\]src[/\\]client[/\\]agent-launcher\.(ts|js)$/,
    `agent-runtime${sep}src${sep}host${sep}bin${sep}agent-sidecar${ext}`,
  )
}

export type LaunchOpts = {
  agentId: string
  cliKind: string
  cwd: string
  modelOverride?: string | null
  socketDir: string
  agentEnv?: Record<string, string>
  intent?: "attachOnly"
  env?: NodeJS.ProcessEnv
}

export type LaunchResult =
  | { kind: "attached"; socket: string; probe: SocketProbe }
  | { kind: "launched"; socket: string; unit: string | null }
  | { kind: "gone"; socket: string }
  | { kind: "failed"; socket: string; reason: string }

export type LaunchPlatformPorts = {
  probe: SidecarProbePort
  process: SidecarProcessPort
}

export const defaultLaunchPorts: LaunchPlatformPorts = {
  probe: localProbePort,
  process: createLocalProcessPort(log),
}

function buildSidecarArgv(opts: LaunchOpts, socket: string): string[] {
  const argv = [
    sidecarEntryPath(opts.env),
    "--agent-id",
    opts.agentId,
    "--cli-kind",
    opts.cliKind,
    "--cwd",
    opts.cwd,
    "--socket",
    socket,
  ]
  if (opts.modelOverride != null && opts.modelOverride !== "") {
    argv.push("--model", opts.modelOverride)
  }
  return argv
}

/**
 * Attach to the agent's sidecar, starting one if nothing answers.
 */
export async function launchOrAttachAgent(
  opts: LaunchOpts,
  ports?: LaunchPlatformPorts,
): Promise<LaunchResult> {
  const env = opts.env ?? process.env
  const activePorts = ports ?? resolveLaunchPorts(env)
  const socket = agentSocketPath(opts.socketDir, opts.agentId)
  const remote = isRemoteLauncherEnv(env)

  if (!remote) {
    const probe = await activePorts.probe.probe(socket)
    const routed = routeLaunchAfterProbe<LaunchResult>(probe, opts.intent, {
      attached: (live) => {
        log.info({ agentId: opts.agentId, socket }, "attaching to running sidecar")
        return { kind: "attached", socket, probe: live }
      },
      gone: () => ({ kind: "gone", socket }),
      failed: (reason) => ({ kind: "failed", socket, reason }),
      launch: () => ({ stop: false }),
    })
    if (routed.stop) return routed.value
  }

  const payload = opts.agentEnv === undefined ? undefined : encodeSidecarAgentEnv(opts.agentEnv)
  if (payload !== undefined && payload.length > SIDECAR_LAUNCH_ENV_LIMIT) {
    return { kind: "failed", socket, reason: "sidecar agent env too large" }
  }

  const argv = buildSidecarArgv(opts, socket)
  const interpreter = process.execPath

  const started = await Promise.resolve(
    activePorts.process.start({
      agentId: opts.agentId,
      interpreter,
      argv,
      env,
      agentEnvPayload: payload,
      intent: opts.intent,
    }),
  )
  if (!started.ok) {
    return { kind: "failed", socket, reason: started.reason }
  }
  if (started.kind === "attached") {
    const probe = await activePorts.probe.probe(socket)
    if (probe.state === "alive") {
      return { kind: "attached", socket, probe }
    }
    return { kind: "failed", socket, reason: "attach without live socket" }
  }
  if (started.kind === "gone") return { kind: "gone", socket }
  return { kind: "launched", socket, unit: started.unit }
}

/** End an agent for good — delegates to the process port (systemd unit stop today). */
export async function stopAgentUnit(
  agentId: string,
  env: NodeJS.ProcessEnv = process.env,
  ports?: LaunchPlatformPorts,
): Promise<boolean> {
  const activePorts = ports ?? resolveLaunchPorts(env)
  return Promise.resolve(activePorts.process.stopUnit(agentId, env))
}

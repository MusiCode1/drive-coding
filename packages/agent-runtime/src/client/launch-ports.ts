import { createLogger } from "@drive-coding/core/log"
import type { LaunchPlatformPorts } from "./agent-launcher.js"
import { createLocalProcessPort, localProbePort } from "./platform/local.js"
import { createRemoteProcessPort } from "./platform/remote.js"

const log = createLogger("backend.agents.launcher")

export function isRemoteLauncherEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const path = env.AGENT_LAUNCHER_SOCKET
  return path !== undefined && path.trim() !== ""
}

export function resolveLaunchPorts(env: NodeJS.ProcessEnv = process.env): LaunchPlatformPorts {
  if (isRemoteLauncherEnv(env)) {
    return { probe: localProbePort, process: createRemoteProcessPort(log) }
  }
  return {
    probe: localProbePort,
    process: createLocalProcessPort(log),
  }
}

import type { createLogger } from "@drive-coding/core/log"
import { decodeSidecarAgentEnv } from "../../sidecar-agent-env.js"
import { agentUnitName } from "../launcher-systemd.js"
import { callLauncher } from "./launcher-rpc.js"
import type { SidecarProcessPort, SidecarStartInput, SidecarStartResult } from "./ports.js"

function controlSocketPath(env: NodeJS.ProcessEnv): string | undefined {
  const path = env.AGENT_LAUNCHER_SOCKET
  return path !== undefined && path !== "" ? path : undefined
}

function argvValue(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  return i === -1 ? undefined : argv[i + 1]
}

export function createRemoteProcessPort(log: ReturnType<typeof createLogger>): SidecarProcessPort {
  return {
    async start(input: SidecarStartInput): Promise<SidecarStartResult> {
      const socketPath = controlSocketPath(input.env)
      if (socketPath === undefined) {
        return { ok: false, reason: "AGENT_LAUNCHER_SOCKET is not set" }
      }

      let agentEnv: Record<string, string> | undefined
      if (input.agentEnvPayload !== undefined) {
        try {
          agentEnv = decodeSidecarAgentEnv(input.agentEnvPayload)
        } catch {
          return { ok: false, reason: "invalid agent env payload" }
        }
      }

      const cliKind = argvValue(input.argv, "--cli-kind")
      const cwd = argvValue(input.argv, "--cwd")
      if (cliKind === undefined || cwd === undefined) {
        return { ok: false, reason: "missing sidecar launch args" }
      }

      const modelOverride = argvValue(input.argv, "--model") ?? null

      try {
        const response = await callLauncher(socketPath, {
          op: "launch",
          agentId: input.agentId,
          cliKind,
          cwd,
          modelOverride,
          agentEnv,
          ...(input.intent === "attachOnly" ? { intent: "attachOnly" as const } : {}),
        })
        if (!response.ok) {
          log.warn({ agentId: input.agentId }, "remote launch rejected")
          return { ok: false, reason: response.error }
        }
        if (response.outcome === "attached") {
          return { ok: true, kind: "attached" }
        }
        if (response.outcome === "gone") {
          return { ok: true, kind: "gone" }
        }
        const unit = response.unit ?? agentUnitName(input.agentId)
        log.info({ agentId: input.agentId, unit }, "remote launch ok")
        return { ok: true, kind: "launched", unit }
      } catch {
        log.warn({ agentId: input.agentId }, "remote launch failed")
        return { ok: false, reason: "remote launch failed" }
      }
    },

    async stopUnit(agentId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
      const socketPath = controlSocketPath(env)
      if (socketPath === undefined) return false
      try {
        const response = await callLauncher(socketPath, { op: "stop", agentId })
        return response.ok
      } catch {
        return false
      }
    },
  }
}
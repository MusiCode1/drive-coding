import { spawn, spawnSync } from "node:child_process"
import type { createLogger } from "@drive-coding/core/log"
import { SIDECAR_AGENT_ENV } from "../../sidecar-agent-env.js"
import { probeAgentSocket } from "../../sockets/agent-sockets.js"
import { agentUnitName, FORWARDED_ENV, hasSystemdUser } from "../launcher-systemd.js"
import type {
  SidecarProbePort,
  SidecarProcessPort,
  SidecarStartInput,
  SidecarStartResult,
} from "./ports.js"

export const localProbePort: SidecarProbePort = {
  probe: (socketPath) => probeAgentSocket(socketPath),
}

export function createLocalProcessPort(log: ReturnType<typeof createLogger>): SidecarProcessPort {
  return {
    start(input: SidecarStartInput): SidecarStartResult {
      const { agentId, interpreter, argv, env, agentEnvPayload } = input

      if (!hasSystemdUser(env)) {
        log.warn(
          { agentId },
          "no systemd user manager — sidecar spawned as a child and will NOT survive a backend restart",
        )
        const child = spawn(interpreter, argv, {
          detached: true,
          stdio: "ignore",
          env: { ...env, [SIDECAR_AGENT_ENV]: agentEnvPayload },
        })
        child.unref()
        return { ok: true, kind: "launched", unit: null }
      }

      const unit = agentUnitName(agentId)
      const setenv: string[] = []
      for (const key of FORWARDED_ENV) {
        const value = env[key]
        if (value !== undefined) setenv.push(`--setenv=${key}=${value}`)
      }
      if (agentEnvPayload !== undefined)
        setenv.push(`--setenv=${SIDECAR_AGENT_ENV}=${agentEnvPayload}`)

      const res = spawnSync(
        "systemd-run",
        ["--user", `--unit=${unit}`, "--collect", "--quiet", ...setenv, interpreter, ...argv],
        { encoding: "utf8" },
      )
      if (res.status !== 0) {
        const failure = res.error as NodeJS.ErrnoException | undefined
        const detail = failure
          ? `${failure.syscall ?? "systemd-run"}: ${failure.code ?? "spawn failed"}`
          : (res.stderr ?? "").trim() || `systemd-run exited ${res.status}`
        const reason =
          agentEnvPayload === undefined ? detail : detail.replaceAll(agentEnvPayload, "<redacted>")
        log.warn({ agentId, reason }, "systemd-run failed")
        return { ok: false, reason }
      }
      log.info({ agentId, unit }, "sidecar launched as transient unit")
      return { ok: true, kind: "launched", unit }
    },

    stopUnit(agentId, env) {
      if (!hasSystemdUser(env)) return false
      const res = spawnSync("systemctl", ["--user", "stop", agentUnitName(agentId)], {
        encoding: "utf8",
        stdio: "ignore",
      })
      return res.status === 0
    },
  }
}

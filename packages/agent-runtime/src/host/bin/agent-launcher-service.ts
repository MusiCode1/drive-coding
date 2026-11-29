#!/usr/bin/env bun
/**
 * agent-launcher-service.ts — control plane for split agent deployment (M2).
 */
import { chmodSync, mkdirSync, unlinkSync } from "node:fs"
import { createServer, type Server, type Socket } from "node:net"
import { dirname } from "node:path"
import { createLogger, initLogger, parseEnvConfig } from "@drive-coding/core/log"
import type { LauncherControlResponse } from "../../client/control-protocol.js"
import {
  METRICS_REQUEST_BYTE_CAP,
  METRICS_RESPONSE_BYTE_CAP,
  type MetricsResponse,
  parseMetricsRequest,
} from "../../client/metrics-protocol.js"
import { callHelper } from "../helper-client.js"
import { parseControlRequest, REQUEST_BYTE_CAP } from "../launcher-control-schemas.js"
import {
  defaultHandleLaunchDeps,
  type HandleLaunchDeps,
  handleLaunch,
} from "../launcher-handle-launch.js"
import { readRegistryEntry, removeRegistryEntry } from "../launcher-registry.js"
import { withAgentQueue } from "../launcher-uuid-queue.js"
import { createLauncherMetricsSampler } from "../process-metrics-collect.js"

export type RunLauncherServiceOptions = {
  launchDeps?: HandleLaunchDeps
}

initLogger(parseEnvConfig())
const log = createLogger("agent-runtime.launcher")

const SOCK_DEADLINE_MS = 30_000

function replyJson(sock: Socket, body: LauncherControlResponse | MetricsResponse): void {
  sock.write(`${JSON.stringify(body)}\n`)
}

function stateDir(env: NodeJS.ProcessEnv): string {
  return env.DC_LAUNCHER_STATE_DIR ?? "/run/dc-launcher"
}

function helperSocket(env: NodeJS.ProcessEnv): string {
  const path = env.AGENT_LAUNCHER_HELPER_SOCKET
  if (path === undefined || path === "") throw new Error("AGENT_LAUNCHER_HELPER_SOCKET is required")
  return path
}

async function handleStop(
  agentId: string,
  env: NodeJS.ProcessEnv,
): Promise<LauncherControlResponse> {
  const entry = readRegistryEntry(stateDir(env), agentId)
  if (entry === undefined) return { ok: false, error: "unknown agent" }
  const helperRes = await callHelper(helperSocket(env), {
    action: "stop",
    agentId,
    invocationId: entry.invocationId,
  })
  if (!helperRes.ok) return { ok: false, error: helperRes.error }
  removeRegistryEntry(stateDir(env), agentId)
  return { ok: true, invocationId: helperRes.invocationId, unit: entry.unit }
}

async function handleMetrics(
  line: string,
  raw: unknown,
  sample: ReturnType<typeof createLauncherMetricsSampler>,
): Promise<MetricsResponse | LauncherControlResponse> {
  if (Buffer.byteLength(line, "utf8") > METRICS_REQUEST_BYTE_CAP) {
    return { ok: false, error: "request too large" }
  }
  const parsed = parseMetricsRequest(raw)
  if ("error" in parsed) return { ok: false, error: parsed.error }
  const collecting = sample(parsed.agentIds)
  if (!collecting) return { ok: false, error: "timeout" }
  const result = { ok: true, ...(await collecting) } as const
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > METRICS_RESPONSE_BYTE_CAP) {
    return { ok: false, error: "limit" }
  }
  return result
}

function createDispatch(env: NodeJS.ProcessEnv, launchDeps: HandleLaunchDeps) {
  const sample = createLauncherMetricsSampler({ stateDir: stateDir(env) })
  return async function dispatch(line: string): Promise<LauncherControlResponse | MetricsResponse> {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      return { ok: false, error: "invalid JSON" }
    }
    if (
      typeof raw === "object" &&
      raw !== null &&
      (raw as Record<string, unknown>).op === "metrics"
    ) {
      return handleMetrics(line, raw, sample)
    }
    if (Buffer.byteLength(line, "utf8") > REQUEST_BYTE_CAP) {
      return { ok: false, error: "request too large" }
    }
    const parsed = parseControlRequest(raw)
    if ("error" in parsed) return { ok: false, error: parsed.error }
    if (parsed.op === "ping") return { ok: true }
    if (parsed.op === "stop") {
      return withAgentQueue(parsed.agentId, () => handleStop(parsed.agentId, env))
    }
    if (parsed.op === "launch") {
      return withAgentQueue(parsed.agentId, () => handleLaunch(parsed, env, launchDeps))
    }
    return { ok: false, error: "unknown op" }
  }
}

function serveClient(
  sock: Socket,
  dispatch: (line: string) => Promise<LauncherControlResponse | MetricsResponse>,
): void {
  const timer = setTimeout(() => {
    try {
      sock.destroy()
    } catch {
      // ignore
    }
  }, SOCK_DEADLINE_MS)
  let buf = ""
  sock.on("close", () => clearTimeout(timer))
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8")
    if (Buffer.byteLength(buf, "utf8") > REQUEST_BYTE_CAP) {
      replyJson(sock, { ok: false, error: "request too large" })
      sock.end()
      return
    }
    const i = buf.indexOf("\n")
    if (i === -1) return
    sock.pause()
    const line = buf.slice(0, i)
    void dispatch(line)
      .then((res) => replyJson(sock, res))
      .catch(() => replyJson(sock, { ok: false, error: "handler error" }))
      .finally(() => {
        clearTimeout(timer)
        sock.end()
      })
  })
}

export async function runLauncherService(
  controlSocket: string,
  env: NodeJS.ProcessEnv,
  options?: RunLauncherServiceOptions,
): Promise<Server> {
  const launchDeps = options?.launchDeps ?? defaultHandleLaunchDeps
  const dispatch = createDispatch(env, launchDeps)
  mkdirSync(dirname(controlSocket), { recursive: true })
  try {
    unlinkSync(controlSocket)
  } catch {
    // fresh bind
  }
  const server = createServer((sock) => serveClient(sock, dispatch))
  await new Promise<void>((resolve, reject) => {
    server.listen(controlSocket, () => resolve())
    server.on("error", reject)
  })
  chmodSync(controlSocket, 0o660)
  log.info({ controlSocket }, "launcher service listening")
  return server
}

if (import.meta.main) {
  const control = process.env.AGENT_LAUNCHER_SOCKET
  if (control === undefined || control === "") {
    console.error("AGENT_LAUNCHER_SOCKET is required")
    process.exit(1)
  }
  runLauncherService(control, process.env).catch((err: unknown) => {
    log.error({ err }, "launcher service failed")
    process.exit(1)
  })
}

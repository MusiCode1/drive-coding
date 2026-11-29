#!/usr/bin/env bun
/**
 * agent-launcher-service.ts — control plane for split agent deployment (M2).
 */
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createServer, type Socket } from "node:net"
import { setTimeout as delay } from "node:timers/promises"
import { createLogger, initLogger, parseEnvConfig } from "@drive-coding/core/log"
import { decideAfterProbe } from "../../client/launch-decision.js"
import { scrubCredentialForwardedEnv } from "../../client/launch-credential.js"
import { type LauncherControlResponse } from "../../client/control-protocol.js"
import { agentSocketPath, probeAgentSocket } from "../../sockets/agent-sockets.js"
import { callHelper } from "../helper-client.js"
import { withAgentQueue } from "../launcher-uuid-queue.js"
import {
  assertAgentEnvSize,
  assertCwdUnderRoots,
  buildSpawnerForwardedEnv,
  launchRootsFromEnv,
  parseControlRequest,
  REQUEST_BYTE_CAP,
} from "../launcher-control-schemas.js"
import {
  readRegistryEntry,
  removeRegistryEntry,
  writeRegistryEntry,
} from "../launcher-registry.js"

initLogger(parseEnvConfig())
const log = createLogger("agent-runtime.launcher")

const SOCK_DEADLINE_MS = 30_000

function reply(sock: Socket, body: LauncherControlResponse): void {
  sock.write(`${JSON.stringify(body)}\n`)
}

function credDir(env: NodeJS.ProcessEnv): string {
  return env.DC_LAUNCHER_CRED_DIR ?? "/run/dc-launcher/creds"
}

function stateDir(env: NodeJS.ProcessEnv): string {
  return env.DC_LAUNCHER_STATE_DIR ?? "/run/dc-launcher"
}

function deploymentDir(env: NodeJS.ProcessEnv): string {
  const path = env.DC_DEPLOYMENT_DIR
  if (path === undefined || path === "") throw new Error("DC_DEPLOYMENT_DIR is required")
  return path
}

function helperSocket(env: NodeJS.ProcessEnv): string {
  const path = env.AGENT_LAUNCHER_HELPER_SOCKET
  if (path === undefined || path === "") throw new Error("AGENT_LAUNCHER_HELPER_SOCKET is required")
  return path
}

function writeCredentialAtomic(root: string, agentId: string, body: string): string {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const file = join(root, `${agentId}.json`)
  const tmp = join(root, `${agentId}.${process.pid}.tmp`)
  writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 })
  renameSync(tmp, file)
  return file
}

type LaunchReq = Extract<ReturnType<typeof parseControlRequest>, { op: "launch" }>

function ownershipAttach(agentId: string, env: NodeJS.ProcessEnv): LauncherControlResponse {
  const entry = readRegistryEntry(stateDir(env), agentId)
  const unit = `dc-agent@${agentId}.service`
  if (entry === undefined || entry.agentId !== agentId || entry.unit !== unit) {
    return { ok: false, error: "socket present without launcher ownership" }
  }
  const result = spawnSync(
    "/usr/bin/systemctl",
    ["show", "--property=ActiveState", "--property=InvocationID", unit],
    { encoding: "utf8", timeout: 2_000 },
  )
  const properties = result.stdout?.split("\n") ?? []
  if (
    result.status !== 0 ||
    !properties.includes("ActiveState=active") ||
    !properties.includes(`InvocationID=${entry.invocationId}`)
  ) {
    return { ok: false, error: "socket unit ownership could not be verified" }
  }
  return { ok: true, outcome: "attached", invocationId: entry.invocationId, unit: entry.unit }
}

async function waitForSidecar(socket: string): Promise<boolean> {
  const deadline = Date.now() + 10_000
  do {
    if ((await probeAgentSocket(socket)).state === "alive") return true
    await delay(100)
  } while (Date.now() < deadline)
  return false
}

async function handleLaunch(req: LaunchReq, env: NodeJS.ProcessEnv): Promise<LauncherControlResponse> {
  const sizeErr = assertAgentEnvSize(req.agentEnv)
  if (sizeErr !== undefined) return { ok: false, error: sizeErr }
  const cwdErr = assertCwdUnderRoots(req.cwd, launchRootsFromEnv(env))
  if (cwdErr !== undefined) return { ok: false, error: cwdErr }

  const socket = agentSocketPath(deploymentDir(env), req.agentId)
  const probe = await probeAgentSocket(socket)
  const decision = decideAfterProbe(probe, req.intent)

  if (req.intent === "attachOnly") {
    if (decision.action === "attached") return ownershipAttach(req.agentId, env)
    if (decision.action === "gone") return { ok: true, outcome: "gone" }
    return { ok: false, error: decision.reason }
  }

  if (decision.action === "attached") return ownershipAttach(req.agentId, env)
  if (decision.action === "failed") return { ok: false, error: decision.reason }

  const forwardedEnv = buildSpawnerForwardedEnv(env)
  if (forwardedEnv === undefined) return { ok: false, error: "spawner env invalid" }
  try {
    scrubCredentialForwardedEnv(forwardedEnv)
  } catch {
    return { ok: false, error: "spawner env invalid" }
  }

  const credential = {
    agentId: req.agentId,
    cliKind: req.cliKind,
    cwd: req.cwd,
    modelOverride: req.modelOverride,
    agentEnv: req.agentEnv,
    forwardedEnv,
  }
  const credPath = writeCredentialAtomic(
    credDir(env),
    req.agentId,
    `${JSON.stringify(credential)}\n`,
  )

  try {
    const helperRes = await callHelper(helperSocket(env), {
      action: "start",
      agentId: req.agentId,
    })
    if (!helperRes.ok) return { ok: false, error: helperRes.error }
    const unit = `dc-agent@${req.agentId}.service`
    writeRegistryEntry(stateDir(env), {
      agentId: req.agentId,
      invocationId: helperRes.invocationId,
      unit,
    })
    if (!(await waitForSidecar(socket))) {
      const stopped = await callHelper(helperSocket(env), {
        action: "stop",
        agentId: req.agentId,
        invocationId: helperRes.invocationId,
      })
      if (stopped.ok) removeRegistryEntry(stateDir(env), req.agentId)
      return { ok: false, error: "sidecar did not become ready" }
    }
    return { ok: true, outcome: "launched", invocationId: helperRes.invocationId, unit }
  } finally {
    try {
      unlinkSync(credPath)
    } catch {
      // already removed
    }
  }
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

async function dispatch(line: string, env: NodeJS.ProcessEnv): Promise<LauncherControlResponse> {
  if (Buffer.byteLength(line, "utf8") > REQUEST_BYTE_CAP) {
    return { ok: false, error: "request too large" }
  }
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return { ok: false, error: "invalid JSON" }
  }
  const parsed = parseControlRequest(raw)
  if ("error" in parsed) return { ok: false, error: parsed.error }
  if (parsed.op === "ping") return { ok: true }
  if (parsed.op === "stop") {
    return withAgentQueue(parsed.agentId, () => handleStop(parsed.agentId, env))
  }
  if (parsed.op === "launch") {
    return withAgentQueue(parsed.agentId, () => handleLaunch(parsed, env))
  }
  return { ok: false, error: "unknown op" }
}

function serveClient(sock: Socket, env: NodeJS.ProcessEnv): void {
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
      reply(sock, { ok: false, error: "request too large" })
      sock.end()
      return
    }
    const i = buf.indexOf("\n")
    if (i === -1) return
    sock.pause()
    const line = buf.slice(0, i)
    void dispatch(line, env)
      .then((res) => reply(sock, res))
      .catch(() => reply(sock, { ok: false, error: "handler error" }))
      .finally(() => {
        clearTimeout(timer)
        sock.end()
      })
  })
}

export async function runLauncherService(controlSocket: string, env: NodeJS.ProcessEnv): Promise<void> {
  mkdirSync(dirname(controlSocket), { recursive: true })
  try {
    unlinkSync(controlSocket)
  } catch {
    // fresh bind
  }
  const server = createServer((sock) => serveClient(sock, env))
  await new Promise<void>((resolve, reject) => {
    server.listen(controlSocket, () => resolve())
    server.on("error", reject)
  })
  chmodSync(controlSocket, 0o660)
  log.info({ controlSocket }, "launcher service listening")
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

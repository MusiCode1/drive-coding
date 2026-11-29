import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LauncherControlResponse } from "../client/control-protocol.js"
import { scrubCredentialForwardedEnv } from "../client/launch-credential.js"
import { routeLaunchAfterProbe } from "../client/launch-orchestration.js"
import { agentSocketPath, probeAgentSocket } from "../sockets/agent-sockets.js"
import { callHelper, type HelperResponse } from "./helper-client.js"
import {
  assertAgentEnvSize,
  assertCwdUnderRoots,
  buildSpawnerForwardedEnv,
  launchRootsFromEnv,
  type parseControlRequest,
} from "./launcher-control-schemas.js"
import {
  type OwnershipAttachDeps,
  ownershipAttach,
  productionOwnershipDeps,
} from "./launcher-ownership.js"
import { removeRegistryEntry, writeRegistryEntry } from "./launcher-registry.js"

export type LaunchReq = Extract<ReturnType<typeof parseControlRequest>, { op: "launch" }>

export type HandleLaunchDeps = {
  probeSocket: (socket: string) => ReturnType<typeof probeAgentSocket>
  callHelper: (socket: string, req: Parameters<typeof callHelper>[1]) => Promise<HelperResponse>
  waitForSidecar: (socket: string) => Promise<boolean>
  ownershipDeps: (env: NodeJS.ProcessEnv) => OwnershipAttachDeps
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

async function defaultWaitForSidecar(socket: string): Promise<boolean> {
  const deadline = Date.now() + 10_000
  do {
    if ((await probeAgentSocket(socket)).state === "alive") return true
    await delay(100)
  } while (Date.now() < deadline)
  return false
}

export const defaultHandleLaunchDeps: HandleLaunchDeps = {
  probeSocket: probeAgentSocket,
  callHelper,
  waitForSidecar: defaultWaitForSidecar,
  ownershipDeps: (env) => productionOwnershipDeps(stateDir(env)),
}

export async function handleLaunch(
  req: LaunchReq,
  env: NodeJS.ProcessEnv,
  deps: HandleLaunchDeps = defaultHandleLaunchDeps,
): Promise<LauncherControlResponse> {
  const sizeErr = assertAgentEnvSize(req.agentEnv)
  if (sizeErr !== undefined) return { ok: false, error: sizeErr }
  const cwdErr = assertCwdUnderRoots(req.cwd, launchRootsFromEnv(env))
  if (cwdErr !== undefined) return { ok: false, error: cwdErr }

  const socket = agentSocketPath(deploymentDir(env), req.agentId)
  const probe = await deps.probeSocket(socket)
  const routed = routeLaunchAfterProbe<LauncherControlResponse>(probe, req.intent, {
    attached: () => ownershipAttach(req.agentId, deps.ownershipDeps(env)),
    gone: () => ({ ok: true, outcome: "gone" }),
    failed: (reason) => ({ ok: false, error: reason }),
    launch: () => ({ stop: false }),
  })
  if (routed.stop) return routed.value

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
    const helperRes = await deps.callHelper(helperSocket(env), {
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
    if (!(await deps.waitForSidecar(socket))) {
      const stopped = await deps.callHelper(helperSocket(env), {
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

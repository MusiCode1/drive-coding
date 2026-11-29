import { randomUUID } from "node:crypto"
import type { DriveCodingConfig } from "@drive-coding/core/config/schema"
import type { AgentRegistry } from "@drive-coding/core"
import { createLogger } from "@drive-coding/core/log"
import { deploymentDir, ensureDeploymentDir } from "../agents/deployment-dir.js"
import type { TerminalAccessVerifier } from "./access.js"
import { resolveAgentCwd } from "./cwd-guard.js"
import { buildMinimalShellEnv, shellEnvLeaksSecrets } from "./minimal-env.js"
import { terminalRuntimeAvailable } from "./platform.js"
import {
  ensureTmuxServer,
  machineLabel,
  tmuxHasSession,
  tmuxKillServer,
  tmuxKillSession,
  tmuxNewSession,
  type TmuxServer,
} from "./tmux.js"
import { resolveWorktreeKey } from "./worktree-key.js"

const log = createLogger("backend.terminal.registry")

export type TerminalDescriptor = {
  id: string
  machine: string
  cwd: string
}

export type TerminalSnapshot =
  | { state: "available" }
  | { state: "ended" }
  | { state: "running"; terminal: TerminalDescriptor }

type TerminalRecord = {
  id: string
  ownerEmail: string
  worktreeKey: string
  cwd: string
  tmuxSession: string
  ended: boolean
}

export type TerminalRegistry = ReturnType<typeof createTerminalRegistry>

export function createTerminalRegistry(opts: {
  config: DriveCodingConfig
  env: NodeJS.ProcessEnv
  registry: AgentRegistry
  access: TerminalAccessVerifier
  fallbackPort: number
}) {
  const deployment = ensureDeploymentDir(deploymentDir(opts.env, opts.fallbackPort))
  let tmux: TmuxServer | undefined
  const byId = new Map<string, TerminalRecord>()
  const byOwnerWorktree = new Map<string, string>()
  const createLocks = new Map<string, Promise<string>>()

  function runtimeOk(): boolean {
    return terminalRuntimeAvailable()
  }

  function allowedRoot(): string | undefined {
    return opts.config.terminal?.allowedRoot?.trim()
  }

  function ensureTmux(): TmuxServer {
    if (!tmux) tmux = ensureTmuxServer(deployment, opts.env)
    return tmux
  }

  function ownerWorktreeKey(email: string, worktreeKey: string): string {
    return `${email}\0${worktreeKey}`
  }

  async function resolveCwdForAgent(
    agentId: string,
  ): Promise<string | { status: number; body: unknown }> {
    const agent = await opts.registry.get(agentId)
    if (!agent) return { status: 404, body: { error: "agent not found" } }
    const root = allowedRoot()
    if (!root) return { status: 403, body: { error: "terminal allowed root not configured" } }
    const guard = resolveAgentCwd(agent.cwd, root)
    if (typeof guard !== "string") {
      if (guard.kind === "missing") return { status: 404, body: { error: "cwd unavailable" } }
      return { status: 403, body: { error: "cwd outside allowed root" } }
    }
    return guard
  }

  function getSnapshot(email: string, worktreeKey: string, cwd: string): TerminalSnapshot {
    const id = byOwnerWorktree.get(ownerWorktreeKey(email, worktreeKey))
    if (!id) return { state: "available" }
    const rec = byId.get(id)
    if (!rec || rec.ended) return { state: "ended" }
    const server = ensureTmux()
    if (!tmuxHasSession(server.socketPath, rec.tmuxSession)) {
      rec.ended = true
      return { state: "ended" }
    }
    return {
      state: "running",
      terminal: { id: rec.id, machine: machineLabel(), cwd: rec.cwd || cwd },
    }
  }

  async function getForAgent(
    agentId: string,
    email: string,
  ): Promise<TerminalSnapshot | { status: number; body: unknown }> {
    if (!opts.access.enabled || !runtimeOk()) return { status: 404, body: { error: "not found" } }
    const cwd = await resolveCwdForAgent(agentId)
    if (typeof cwd !== "string") return cwd
    const key = resolveWorktreeKey(cwd)
    return getSnapshot(email, key, cwd)
  }

  async function openForAgent(
    agentId: string,
    email: string,
  ): Promise<TerminalDescriptor | { status: number; body: unknown }> {
    if (!opts.access.enabled || !runtimeOk()) return { status: 404, body: { error: "not found" } }
    const cwdRes = await resolveCwdForAgent(agentId)
    if (typeof cwdRes !== "string") return cwdRes
    const worktreeKey = resolveWorktreeKey(cwdRes)
    const lockKey = ownerWorktreeKey(email, worktreeKey)
    const existing = getSnapshot(email, worktreeKey, cwdRes)
    if (existing.state === "running") return existing.terminal
    if (existing.state === "ended") {
      const staleId = byOwnerWorktree.get(lockKey)
      if (staleId) {
        byId.delete(staleId)
        byOwnerWorktree.delete(lockKey)
      }
    }

    const pending = createLocks.get(lockKey)
    if (pending) {
      const id = await pending
      const rec = byId.get(id)
      if (rec && !rec.ended) {
        return { id: rec.id, machine: machineLabel(), cwd: rec.cwd }
      }
    }

    const createPromise = (async (): Promise<string> => {
      const id = randomUUID()
      const session = `dc-${id.slice(0, 8)}`
      const server = ensureTmux()
      const shellEnv = buildMinimalShellEnv(opts.env, cwdRes)
      const leak = shellEnvLeaksSecrets(shellEnv)
      if (leak) {
        throw new Error(`refusing shell with secret env key ${leak}`)
      }
      tmuxNewSession(server.socketPath, session, cwdRes, shellEnv)
      const rec: TerminalRecord = {
        id,
        ownerEmail: email,
        worktreeKey,
        cwd: cwdRes,
        tmuxSession: session,
        ended: false,
      }
      byId.set(id, rec)
      byOwnerWorktree.set(lockKey, id)
      log.info({ id, agentId, email, cwd: cwdRes }, "terminal session created")
      return id
    })()

    createLocks.set(lockKey, createPromise)
    try {
      const id = await createPromise
      const rec = byId.get(id)
      if (!rec) return { status: 500, body: { error: "internal" } }
      return { id: rec.id, machine: machineLabel(), cwd: rec.cwd }
    } finally {
      createLocks.delete(lockKey)
    }
  }

  function getRecord(id: string): TerminalRecord | undefined {
    const rec = byId.get(id)
    if (!rec || rec.ended) return undefined
    return rec
  }

  function assertOwner(id: string, email: string): TerminalRecord | undefined {
    const rec = getRecord(id)
    if (!rec) return undefined
    if (rec.ownerEmail !== email) return undefined
    return rec
  }

  function end(id: string, email: string): boolean {
    const rec = assertOwner(id, email)
    if (!rec) return false
    rec.ended = true
    const server = ensureTmux()
    tmuxKillSession(server.socketPath, rec.tmuxSession)
    byOwnerWorktree.delete(ownerWorktreeKey(rec.ownerEmail, rec.worktreeKey))
    return true
  }

  function shutdown(): void {
    if (tmux) {
      for (const rec of byId.values()) {
        if (!rec.ended) tmuxKillSession(tmux.socketPath, rec.tmuxSession)
      }
      tmuxKillServer(tmux.socketPath)
      tmux = undefined
    }
    byId.clear()
    byOwnerWorktree.clear()
  }

  return {
    getForAgent,
    openForAgent,
    getRecord,
    assertOwner,
    end,
    shutdown,
    tmuxSocketPath: () => ensureTmux().socketPath,
    tmuxAttachSession: (id: string) => byId.get(id)?.tmuxSession,
  }
}

import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
import { createLogger } from "@drive-coding/core/log"
import { buildMinimalShellEnv } from "./minimal-env.js"

const log = createLogger("backend.terminal.tmux")

export type TmuxServer = {
  socketPath: string
  serverName: string
}

export function tmuxSocketPath(deploymentDir: string): string {
  return join(deploymentDir, "terminal", "tmux.sock")
}

export function machineLabel(): string {
  return hostname()
}

/** Start (or recover) a private tmux server for this backend instance. */
export function ensureTmuxServer(deploymentDir: string, env: NodeJS.ProcessEnv): TmuxServer {
  const dir = join(deploymentDir, "terminal")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const socketPath = join(dir, "tmux.sock")
  const serverName = `dc-term-${process.pid}`
  if (existsSync(socketPath)) {
    const alive = spawnSync("tmux", ["-S", socketPath, "list-sessions"], { encoding: "utf8" })
    if (alive.status !== 0) {
      log.warn({ socketPath }, "stale tmux socket — removing")
      rmSync(socketPath, { force: true })
    }
  }
  execFileSync("tmux", ["-S", socketPath, "-f", "/dev/null", "start-server"], {
    env: buildMinimalShellEnv(env, deploymentDir),
  })
  return { socketPath, serverName }
}

export function tmuxHasSession(socketPath: string, sessionName: string): boolean {
  const r = spawnSync("tmux", ["-S", socketPath, "has-session", "-t", sessionName], {
    encoding: "utf8",
  })
  return r.status === 0
}

export function tmuxNewSession(
  socketPath: string,
  sessionName: string,
  cwd: string,
  shellEnv: Record<string, string>,
): void {
  const args = [
    "-S",
    socketPath,
    "-f",
    "/dev/null",
    "new-session",
    "-d",
    "-s",
    sessionName,
    "-c",
    cwd,
  ]
  for (const [k, v] of Object.entries(shellEnv)) {
    args.push("-e", `${k}=${v}`)
  }
  execFileSync("tmux", args, { env: shellEnv, cwd })
}

export function tmuxKillSession(socketPath: string, sessionName: string): void {
  try {
    execFileSync("tmux", ["-S", socketPath, "kill-session", "-t", sessionName], { stdio: "ignore" })
  } catch {
    // session may already be gone
  }
}

export function tmuxKillServer(socketPath: string): void {
  try {
    execFileSync("tmux", ["-S", socketPath, "kill-server"], { stdio: "ignore" })
  } catch {
    // ignore
  }
  if (existsSync(socketPath)) rmSync(socketPath, { force: true })
}

export function tmuxAttachCmd(socketPath: string, sessionName: string): string[] {
  return ["tmux", "-S", socketPath, "-f", "/dev/null", "attach", "-t", sessionName]
}

import { execFileSync, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, rmSync } from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"
export type TmuxServer = {
  socketPath: string
}

export function machineLabel(): string {
  return hostname()
}

/** Allocate the private socket. The first new-session starts tmux atomically. */
export function allocateTmuxServer(deploymentDir: string): TmuxServer {
  const dir = join(deploymentDir, "terminal")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return { socketPath: join(dir, `tmux-${randomBytes(6).toString("hex")}.sock`) }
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

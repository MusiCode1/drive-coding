import { spawnSync } from "node:child_process"

/** Unit name for an agent. Stable, so a later `systemctl stop` can find it. */
export function agentUnitName(agentId: string): string {
  return `dc-agent-${agentId}`
}

export const FORWARDED_ENV = [
  "PATH",
  "HOME",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "CLI_SPECS_FILE",
  "CLI_SPECS_JSON",
  "OPENCODE_BIN",
  "OPENCODE_ARGS",
  "LOG_LEVEL",
  "LOG_NS",
  "LOG_FORMAT",
] as const

/** Is there a user service manager to talk to? */
export function hasSystemdUser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (process.platform !== "linux") return false
  if (env.XDG_RUNTIME_DIR === undefined || env.XDG_RUNTIME_DIR === "") return false
  const probe = spawnSync("systemd-run", ["--version"], { stdio: "ignore" })
  return probe.status === 0
}

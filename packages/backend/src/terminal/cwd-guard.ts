import { realpathSync, statSync } from "node:fs"

export type CwdGuardError =
  | { kind: "missing" }
  | { kind: "outside_root"; cwd: string; root: string }

/**
 * Resolve agent cwd to a real path and ensure it stays under `allowedRoot`.
 * Throws HTTP-mappable errors via the caller.
 */
export function resolveAgentCwd(agentCwd: string, allowedRoot: string): string | CwdGuardError {
  let resolved: string
  let root: string
  try {
    resolved = realpathSync(agentCwd)
    root = realpathSync(allowedRoot)
    if (!statSync(resolved).isDirectory() || !statSync(root).isDirectory()) {
      return { kind: "missing" }
    }
  } catch {
    return { kind: "missing" }
  }
  const prefix = root.endsWith("/") ? root : `${root}/`
  if (resolved !== root && !resolved.startsWith(prefix)) {
    return { kind: "outside_root", cwd: resolved, root }
  }
  return resolved
}

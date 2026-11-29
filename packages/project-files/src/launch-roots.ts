import { resolve } from "node:path"

/** Same parser as `launchRootsFromEnv` in agent-runtime — shared across launcher, BE, dc-files. */
export function launchRootsFromEnv(env: NodeJS.ProcessEnv): string[] {
  const roots: string[] = []
  const configured = env.DC_LAUNCHER_CWD_ROOTS
  if (configured !== undefined && configured !== "") {
    for (const part of configured.split(":")) {
      if (part) roots.push(part)
    }
  }
  return roots.map((r) => resolve(r))
}

export function validateSplitProjectRoots(
  env: NodeJS.ProcessEnv,
  localBeStateDir: string | undefined,
): string | undefined {
  if (env.AGENT_LAUNCHER_SOCKET === undefined || env.AGENT_LAUNCHER_SOCKET === "") {
    return undefined
  }
  const roots = launchRootsFromEnv(env)
  if (roots.length === 0) return "split deployment requires DC_LAUNCHER_CWD_ROOTS"
  const seen = new Set<string>()
  for (const root of roots) {
    const norm = resolve(root)
    if (seen.has(norm)) return "duplicate project root"
    seen.add(norm)
    if (localBeStateDir !== undefined && norm.startsWith(resolve(localBeStateDir))) {
      return "project root overlaps backend state directory"
    }
  }
  return undefined
}
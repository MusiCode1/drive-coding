import { resolve } from "node:path"
import { isPathUnderRoot } from "./path.js"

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
    if (seen.has(root)) return "duplicate project root"
    if ([...seen].some((other) => isPathUnderRoot(root, other) || isPathUnderRoot(other, root))) {
      return "project roots overlap"
    }
    seen.add(root)
    if (
      localBeStateDir !== undefined &&
      (isPathUnderRoot(root, localBeStateDir) || isPathUnderRoot(localBeStateDir, root))
    ) {
      return "project root overlaps backend state directory"
    }
  }
  return undefined
}

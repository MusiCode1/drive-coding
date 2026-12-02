import { join } from "node:path"

const DEFAULT_MAX_GROUPS = 64

export type CgroupWalkIo = {
  readFile: (path: string) => string | undefined
  readDir: (path: string) => string[] | undefined
}

function cgroupFsPath(controlGroup: string, cgroupRoot: string): string | undefined {
  const rel = controlGroup.replace(/^\//, "").trim()
  if (rel === "" || rel.includes("..")) return undefined
  const abs = join(cgroupRoot, rel)
  if (!abs.startsWith(cgroupRoot)) return undefined
  return abs
}

function parseProcs(content: string): number[] {
  return content
    .split("\n")
    .map((l) => Number(l.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => a - b)
}

/**
 * Collect PIDs from the unit cgroup and descendant cgroups (bounded traversal).
 */
export function collectCgroupProcessIds(
  controlGroup: string,
  cgroupRoot: string,
  limits: { maxGroups?: number; maxPids: number },
  io: CgroupWalkIo,
): { pids: number[]; truncated: boolean; groupsVisited: number } {
  const rootPath = cgroupFsPath(controlGroup, cgroupRoot)
  if (rootPath === undefined) return { pids: [], truncated: false, groupsVisited: 0 }

  const maxGroups = limits.maxGroups ?? DEFAULT_MAX_GROUPS
  const queue = [rootPath]
  const seenDirs = new Set<string>()
  const pids = new Set<number>()
  let groupsVisited = 0
  let truncated = false

  while (queue.length > 0 && groupsVisited < maxGroups) {
    const dir = queue.shift()
    if (dir === undefined || seenDirs.has(dir)) continue
    seenDirs.add(dir)
    groupsVisited++

    const procs = io.readFile(join(dir, "cgroup.procs"))
    if (procs !== undefined) {
      for (const pid of parseProcs(procs)) {
        if (pids.has(pid)) continue
        if (pids.size >= limits.maxPids) {
          truncated = true
          break
        }
        pids.add(pid)
      }
    }
    if (pids.size >= limits.maxPids && truncated) break

    const entries = io.readDir(dir)
    if (entries !== undefined) {
      for (const name of entries) {
        if (queue.length + groupsVisited >= maxGroups) {
          truncated = true
          break
        }
        queue.push(join(dir, name))
      }
    }
  }
  if (queue.length > 0 && groupsVisited >= maxGroups) truncated = true

  return { pids: [...pids], truncated, groupsVisited }
}

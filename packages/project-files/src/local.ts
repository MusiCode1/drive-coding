import { readdir, realpath, stat } from "node:fs/promises"
import { relative } from "node:path"
import { NOISE_DIRS } from "./noise.js"
import { isAbsolutePath, isPathUnderRoot, normalizeRealpath } from "./path.js"

type PathResult = { status: 200; path: string } | { status: 403 | 404 }

export async function resolveLocalFilePath(
  path: string,
  allowedBase?: string,
  splitRoots?: readonly string[],
): Promise<PathResult> {
  let real: string
  try {
    real = normalizeRealpath(await realpath(path))
  } catch {
    return { status: 404 }
  }
  if (splitRoots !== undefined && !splitRoots.some((root) => isPathUnderRoot(root, real))) {
    return { status: 403 }
  }
  if (allowedBase !== undefined) {
    const safeBase = await realpath(allowedBase).catch(() => allowedBase)
    const rel = relative(safeBase, real)
    if (rel.startsWith("..") || isAbsolutePath(rel)) return { status: 403 }
  }
  return { status: 200, path: real }
}

type BrowseResult =
  | { status: 200; path: string; entries: { name: string; isDir: boolean }[] }
  | { status: 403 | 404 | 500 }

export async function browseLocalDirectory(
  normalized: string,
  showHidden: boolean,
  allowedBase?: string,
  splitRoots?: readonly string[],
): Promise<BrowseResult> {
  const local = await resolveLocalFilePath(normalized, allowedBase, splitRoots)
  if (local.status !== 200) return local
  try {
    const dirents = await readdir(local.path, { withFileTypes: true, encoding: "utf8" })
    const entries = dirents
      .filter((entry) => showHidden || (!entry.name.startsWith(".") && !NOISE_DIRS.has(entry.name)))
      .map((entry) => ({ name: entry.name, isDir: entry.isDirectory() || entry.isSymbolicLink() }))
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
        return a.name.localeCompare(b.name)
      })
    return { status: 200, path: local.path, entries }
  } catch {
    return { status: 500 }
  }
}

export async function localFileSize(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size
  } catch {
    return undefined
  }
}

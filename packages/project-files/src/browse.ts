import { readdir, realpath, stat } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { isHiddenEntry } from "./noise.js"
import { isAbsolutePath, isPathUnderRoot, normalizeRealpath } from "./path.js"
import { MAX_BROWSE_ENTRIES, MAX_BROWSE_JSON_BYTES, MAX_ENTRY_NAME_BYTES } from "./limits.js"

export type BrowseEntry = { name: string; isDir: boolean }

export type BrowseResult =
  | { ok: true; path: string; entries: BrowseEntry[] }
  | { ok: false; code: "bad_request" | "forbidden" | "not_found" | "too_large" }

export type BrowseOpts = {
  projectRoots: string[]
  path: string
  showHidden: boolean
  /** Lexical path under root for split (symlink root preserved). */
  lexicalPath?: boolean
  blockedPaths?: string[]
}

function entryNameAllowed(name: string): boolean {
  return Buffer.byteLength(name, "utf8") <= MAX_ENTRY_NAME_BYTES
}

function isBlockedServiceTarget(real: string, blocked: string[]): boolean {
  for (const b of blocked) {
    if (real === b || real.startsWith(`${b}/`)) return true
  }
  return false
}

async function entryKind(full: string): Promise<"dir" | "file" | "symlink" | "special"> {
  const st = await stat(full)
  if (st.isDirectory()) return "dir"
  if (st.isFile()) return "file"
  if (st.isSymbolicLink()) return "symlink"
  return "special"
}

export async function browseDirectory(opts: BrowseOpts): Promise<BrowseResult> {
  if (!isAbsolutePath(opts.path)) {
    return { ok: false, code: "bad_request" }
  }
  const normalized = resolve(opts.path)
  let real: string
  try {
    real = normalizeRealpath(await realpath(normalized))
  } catch {
    return { ok: false, code: "not_found" }
  }

  const underRoot = opts.projectRoots.some((root) => isPathUnderRoot(root, real))
  if (!underRoot) {
    return { ok: false, code: "forbidden" }
  }

  if (opts.blockedPaths !== undefined && isBlockedServiceTarget(real, opts.blockedPaths)) {
    return { ok: false, code: "forbidden" }
  }

  let dirents: import("node:fs").Dirent<string>[]
  try {
    dirents = await readdir(real, { withFileTypes: true, encoding: "utf8" })
  } catch {
    return { ok: false, code: "not_found" }
  }

  const showHidden = opts.showHidden
  const visibleDirents = showHidden
    ? dirents
    : (
        await Promise.all(
          dirents.map(async (d) => ({
            d,
            hidden: await isHiddenEntry(d.name, join(real, d.name)),
          })),
        )
      )
          .filter((x) => !x.hidden)
          .map((x) => x.d)

  const entries: BrowseEntry[] = []
  for (const d of visibleDirents) {
    if (!entryNameAllowed(d.name)) continue
    const full = join(real, d.name)
    if (d.isDirectory()) {
      entries.push({ name: d.name, isDir: true })
      continue
    }
    if (d.isSymbolicLink()) {
      try {
        const kind = await entryKind(full)
        if (kind === "special") continue
        if (kind === "symlink") {
          const target = normalizeRealpath(await realpath(full))
          const internal = opts.projectRoots.some((root) => isPathUnderRoot(root, target))
          if (!internal) continue
          const targetKind = await stat(target).then((s) =>
            s.isDirectory() ? "dir" : s.isFile() ? "file" : "special",
          )
          if (targetKind === "special") continue
          entries.push({ name: d.name, isDir: targetKind === "dir" })
          continue
        }
        entries.push({ name: d.name, isDir: kind === "dir" })
      } catch {
        continue
      }
      continue
    }
    if (d.isFile()) {
      entries.push({ name: d.name, isDir: false })
    }
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  if (entries.length > MAX_BROWSE_ENTRIES) {
    return { ok: false, code: "too_large" }
  }

  const responsePath = opts.lexicalPath ? normalized : real
  const json = JSON.stringify({ path: responsePath, entries })
  if (Buffer.byteLength(json, "utf8") > MAX_BROWSE_JSON_BYTES) {
    return { ok: false, code: "too_large" }
  }

  return { ok: true, path: responsePath, entries }
}
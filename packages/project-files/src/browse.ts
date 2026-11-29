import { lstat, readdir, realpath, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { isHiddenEntry } from "./noise.js"
import {
  isAbsolutePath,
  isPathUnderRoot,
  normalizeRealpath,
  resolveProjectRoots,
  isRealUnderResolvedRoots,
  isUnderResolvedRoots,
  type ResolvedProjectRoots,
} from "./path.js"
import {
  MAX_BROWSE_ENTRIES,
  MAX_BROWSE_JSON_BYTES,
  MAX_ENTRY_NAME_BYTES,
  isBlockedServicePath,
} from "./limits.js"
import { mapFsErrorToReadCode } from "./read.js"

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
  resolvedRoots?: ResolvedProjectRoots
}

function entryNameAllowed(name: string): boolean {
  return Buffer.byteLength(name, "utf8") <= MAX_ENTRY_NAME_BYTES
}

function mapBrowseFsError(err: unknown): "bad_request" | "forbidden" | "not_found" | "too_large" {
  const mapped = mapFsErrorToReadCode(err)
  if (mapped === "unsupported_type") return "forbidden"
  if (mapped === "bad_request") return "bad_request"
  if (mapped === "too_large") return "too_large"
  return mapped
}

async function entryKind(full: string): Promise<"dir" | "file" | "symlink" | "special"> {
  const st = await lstat(full)
  if (st.isSymbolicLink()) return "symlink"
  if (st.isDirectory()) return "dir"
  if (st.isFile()) return "file"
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
  } catch (err) {
    return { ok: false, code: mapBrowseFsError(err) }
  }

  const resolved = opts.resolvedRoots ?? (await resolveProjectRoots(opts.projectRoots))
  if (!isUnderResolvedRoots(resolved, normalized, real)) {
    return { ok: false, code: "forbidden" }
  }

  if (isBlockedServicePath(real, opts.blockedPaths)) {
    return { ok: false, code: "forbidden" }
  }

  let dirents: import("node:fs").Dirent<string>[]
  try {
    dirents = await readdir(real, { withFileTypes: true, encoding: "utf8" })
  } catch (err) {
    return { ok: false, code: mapBrowseFsError(err) }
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
          if (isBlockedServicePath(target, opts.blockedPaths)) continue
          const internal = isRealUnderResolvedRoots(resolved, target)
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
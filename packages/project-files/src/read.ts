import { createReadStream } from "node:fs"
import { access, lstat, open, realpath, stat } from "node:fs/promises"
import { constants } from "node:fs"
import { resolve } from "node:path"
import type { Readable } from "node:stream"
import { MAX_AUDIO_RANGE_FILE_BYTES, READ_CHUNK_BYTES } from "./limits.js"
import { isPathUnderRoot, normalizeRealpath } from "./path.js"

export type ReadErrorCode =
  | "bad_request"
  | "forbidden"
  | "not_found"
  | "too_large"
  | "unsupported_type"

export type PrepareReadInput = {
  path: string
  projectRoots: readonly string[]
  blockedPaths?: readonly string[]
  rangeStart?: number
  rangeEndInclusive?: number
  hasRangeHeader: boolean
  /** Cap for full-body reads (8 MiB text/image, 32 MiB audio). */
  maxFullBytes: number
}

export type PrepareReadOk = {
  ok: true
  realPath: string
  fileSize: number
  readStart: number
  readLength: number
  stream: Readable
}

export type PrepareReadResult = PrepareReadOk | { ok: false; code: ReadErrorCode }

function isBlocked(real: string, blocked: readonly string[] | undefined): boolean {
  if (blocked === undefined) return false
  for (const b of blocked) {
    if (real === b || real.startsWith(`${b}/`)) return true
  }
  return false
}

async function assertReadableFile(real: string): Promise<ReadErrorCode | undefined> {
  const st = await lstat(real)
  if (st.isSymbolicLink()) {
    try {
      const target = normalizeRealpath(await realpath(real))
      const kind = await stat(target)
      if (!kind.isFile()) return "unsupported_type"
      return undefined
    } catch {
      return "not_found"
    }
  }
  if (st.isFile()) return undefined
  if (st.isDirectory()) return "unsupported_type"
  return "unsupported_type"
}

export async function prepareProjectFileRead(input: PrepareReadInput): Promise<PrepareReadResult> {
  if (!input.path.startsWith("/")) {
    return { ok: false, code: "bad_request" }
  }
  const normalized = resolve(input.path)
  const underRoot = input.projectRoots.some((root) => isPathUnderRoot(root, normalized))
  if (!underRoot) {
    return { ok: false, code: "forbidden" }
  }

  let real: string
  try {
    real = normalizeRealpath(await realpath(normalized))
  } catch {
    return { ok: false, code: "not_found" }
  }

  if (!input.projectRoots.some((root) => isPathUnderRoot(root, real))) {
    return { ok: false, code: "forbidden" }
  }
  if (isBlocked(real, input.blockedPaths)) {
    return { ok: false, code: "forbidden" }
  }

  const kindErr = await assertReadableFile(real)
  if (kindErr !== undefined) {
    return { ok: false, code: kindErr }
  }

  try {
    await access(real, constants.R_OK)
  } catch {
    return { ok: false, code: "forbidden" }
  }

  const fileSize = (await stat(real)).size
  const hasRange = input.hasRangeHeader
  const maxFile = hasRange ? MAX_AUDIO_RANGE_FILE_BYTES : input.maxFullBytes

  if (fileSize > maxFile) {
    return { ok: false, code: "too_large" }
  }

  let readStart = 0
  let readLength = fileSize
  if (hasRange) {
    const start = input.rangeStart
    const endInclusive = input.rangeEndInclusive
    if (start === undefined || endInclusive === undefined) {
      return { ok: false, code: "bad_request" }
    }
    if (start < 0 || start >= fileSize || endInclusive < start) {
      return { ok: false, code: "bad_request" }
    }
    readStart = start
    readLength = Math.min(endInclusive, fileSize - 1) - start + 1
  } else if (fileSize > input.maxFullBytes) {
    return { ok: false, code: "too_large" }
  }

  const stream = createReadStream(real, {
    start: readStart,
    end: readStart + readLength - 1,
    highWaterMark: READ_CHUNK_BYTES,
  })

  return {
    ok: true,
    realPath: real,
    fileSize,
    readStart,
    readLength,
    stream,
  }
}

export async function statProjectFile(
  path: string,
  projectRoots: readonly string[],
  blockedPaths?: readonly string[],
): Promise<{ ok: true; size: number } | { ok: false; code: ReadErrorCode }> {
  if (!path.startsWith("/")) return { ok: false, code: "bad_request" }
  const normalized = resolve(path)
  if (!projectRoots.some((root) => isPathUnderRoot(root, normalized))) {
    return { ok: false, code: "forbidden" }
  }
  let real: string
  try {
    real = normalizeRealpath(await realpath(normalized))
  } catch {
    return { ok: false, code: "not_found" }
  }
  if (!projectRoots.some((root) => isPathUnderRoot(root, real))) {
    return { ok: false, code: "forbidden" }
  }
  if (isBlocked(real, blockedPaths)) return { ok: false, code: "forbidden" }
  const kindErr = await assertReadableFile(real)
  if (kindErr !== undefined) return { ok: false, code: kindErr }
  try {
    await access(real, constants.R_OK)
  } catch {
    return { ok: false, code: "forbidden" }
  }
  const size = (await stat(real)).size
  return { ok: true, size }
}

export async function readFullFileWithinCap(
  real: string,
  capBytes: number,
): Promise<Uint8Array | ReadErrorCode> {
  const size = (await stat(real)).size
  if (size > capBytes) return "too_large"
  const fd = await open(real, "r")
  try {
    const buf = Buffer.alloc(size)
    await fd.read(buf, 0, size, 0)
    return new Uint8Array(buf)
  } finally {
    await fd.close()
  }
}
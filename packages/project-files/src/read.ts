import { constants } from "node:fs"
import { access, lstat, open, readlink, realpath, stat } from "node:fs/promises"
import { resolve } from "node:path"
import { Readable } from "node:stream"
import { isBlockedServicePath, MAX_AUDIO_RANGE_FILE_BYTES, READ_CHUNK_BYTES } from "./limits.js"
import {
  isPathUnderRoot,
  isUnderResolvedRoots,
  normalizeRealpath,
  type ResolvedProjectRoots,
  resolveProjectRoots,
} from "./path.js"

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
  /** Pre-resolved roots (optional — avoids repeated realpath on roots). */
  resolvedRoots?: ResolvedProjectRoots
}

export type PrepareReadOk = {
  ok: true
  realPath: string
  fileSize: number
  readStart: number
  readLength: number
  stream: Readable
  closeStream: () => void
}

export type PrepareReadResult = PrepareReadOk | { ok: false; code: ReadErrorCode }

export function mapFsErrorToReadCode(err: unknown): ReadErrorCode {
  const code = (err as NodeJS.ErrnoException | undefined)?.code
  if (code === "ENOENT") return "not_found"
  if (code === "EACCES" || code === "EPERM" || code === "ELOOP") return "forbidden"
  if (code === "EISDIR" || code === "ENOTDIR") return "unsupported_type"
  return "not_found"
}

async function rootsForInput(
  projectRoots: readonly string[],
  cached?: ResolvedProjectRoots,
): Promise<ResolvedProjectRoots> {
  return cached ?? resolveProjectRoots(projectRoots)
}

async function assertReadableFile(real: string): Promise<ReadErrorCode | undefined> {
  let st: Awaited<ReturnType<typeof lstat>>
  try {
    st = await lstat(real)
  } catch (err) {
    return mapFsErrorToReadCode(err)
  }
  if (st.isSymbolicLink()) {
    try {
      const target = normalizeRealpath(await realpath(real))
      const kind = await stat(target)
      if (!kind.isFile()) return "unsupported_type"
      return undefined
    } catch (err) {
      return mapFsErrorToReadCode(err)
    }
  }
  if (st.isFile()) return undefined
  if (st.isDirectory()) return "unsupported_type"
  return "unsupported_type"
}

type VerifiedOpen = {
  stream: Readable
  fileSize: number
  close: () => void
}

/** Open once, fstat on fd, confirm /proc/self/fd target matches before streaming. */
async function openVerifiedFileRead(
  realPath: string,
  readStart: number,
  readLength: number,
): Promise<VerifiedOpen | ReadErrorCode> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const st = await handle.stat()
    if (!st.isFile()) {
      await handle.close()
      return "unsupported_type"
    }
    const fdLink = normalizeRealpath(await readlink(`/proc/self/fd/${handle.fd}`))
    const expected = normalizeRealpath(realPath)
    if (fdLink !== expected) {
      await handle.close()
      return "forbidden"
    }
    const fileSize = st.size
    let closed = false
    const stream =
      readLength === 0
        ? Readable.from([])
        : handle.createReadStream({
            start: readStart,
            end: readStart + readLength - 1,
            highWaterMark: READ_CHUNK_BYTES,
          })
    const closeOnce = () => {
      if (closed) return
      closed = true
      const h = handle
      handle = undefined
      if (!stream.destroyed) stream.destroy()
      void h?.close().catch(() => undefined)
    }
    return {
      stream,
      fileSize,
      close: closeOnce,
    }
  } catch (err) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined)
    }
    return mapFsErrorToReadCode(err)
  }
}

export async function prepareProjectFileRead(input: PrepareReadInput): Promise<PrepareReadResult> {
  if (!input.path.startsWith("/")) {
    return { ok: false, code: "bad_request" }
  }
  const normalized = resolve(input.path)
  const resolved = await rootsForInput(input.projectRoots, input.resolvedRoots)
  if (!resolved.lexical.some((root) => isPathUnderRoot(root, normalized))) {
    return { ok: false, code: "forbidden" }
  }

  let real: string
  try {
    real = normalizeRealpath(await realpath(normalized))
  } catch (err) {
    return { ok: false, code: mapFsErrorToReadCode(err) }
  }

  if (!isUnderResolvedRoots(resolved, normalized, real)) {
    return { ok: false, code: "forbidden" }
  }
  if (isBlockedServicePath(real, input.blockedPaths)) {
    return { ok: false, code: "forbidden" }
  }

  const kindErr = await assertReadableFile(real)
  if (kindErr !== undefined) {
    return { ok: false, code: kindErr }
  }

  try {
    await access(real, constants.R_OK)
  } catch (err) {
    return { ok: false, code: mapFsErrorToReadCode(err) }
  }

  let fileSize: number
  try {
    fileSize = (await stat(real)).size
  } catch (err) {
    return { ok: false, code: mapFsErrorToReadCode(err) }
  }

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

  const opened = await openVerifiedFileRead(real, readStart, readLength)
  if (typeof opened === "string") {
    return { ok: false, code: opened }
  }
  if (opened.fileSize !== fileSize) {
    opened.close()
    return { ok: false, code: "forbidden" }
  }

  return {
    ok: true,
    realPath: real,
    fileSize: opened.fileSize,
    readStart,
    readLength,
    stream: opened.stream,
    closeStream: opened.close,
  }
}

export async function statProjectFile(
  path: string,
  projectRoots: readonly string[],
  blockedPaths?: readonly string[],
  resolvedRoots?: ResolvedProjectRoots,
): Promise<{ ok: true; size: number } | { ok: false; code: ReadErrorCode }> {
  if (!path.startsWith("/")) return { ok: false, code: "bad_request" }
  const normalized = resolve(path)
  const resolved = await rootsForInput(projectRoots, resolvedRoots)
  if (!resolved.lexical.some((root) => isPathUnderRoot(root, normalized))) {
    return { ok: false, code: "forbidden" }
  }
  let real: string
  try {
    real = normalizeRealpath(await realpath(normalized))
  } catch (err) {
    return { ok: false, code: mapFsErrorToReadCode(err) }
  }
  if (!isUnderResolvedRoots(resolved, normalized, real)) {
    return { ok: false, code: "forbidden" }
  }
  if (isBlockedServicePath(real, blockedPaths)) return { ok: false, code: "forbidden" }
  const kindErr = await assertReadableFile(real)
  if (kindErr !== undefined) return { ok: false, code: kindErr }
  try {
    await access(real, constants.R_OK)
  } catch (err) {
    return { ok: false, code: mapFsErrorToReadCode(err) }
  }
  try {
    const size = (await stat(real)).size
    return { ok: true, size }
  } catch (err) {
    return { ok: false, code: mapFsErrorToReadCode(err) }
  }
}

export async function readFullFileWithinCap(
  real: string,
  capBytes: number,
): Promise<Uint8Array | ReadErrorCode> {
  let size: number
  try {
    size = (await stat(real)).size
  } catch (err) {
    return mapFsErrorToReadCode(err)
  }
  if (size > capBytes) return "too_large"
  const opened = await openVerifiedFileRead(real, 0, size)
  if (typeof opened === "string") return opened
  try {
    const chunks: Buffer[] = []
    for await (const chunk of opened.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return new Uint8Array(Buffer.concat(chunks))
  } catch (err) {
    return mapFsErrorToReadCode(err)
  } finally {
    opened.close()
  }
}

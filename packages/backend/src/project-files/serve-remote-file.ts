import { extname } from "node:path"
import { dcFilesRead, dcFilesReadStream, dcFilesStat } from "@drive-coding/project-files/client"
import type { Context } from "hono"
import {
  MAX_AUDIO_FILE_BYTES,
  MAX_AUDIO_FULL_BYTES,
  MAX_FILE_BYTES,
} from "../delivery/http-fs-file.js"
import { parseBytesRange } from "../delivery/http-fs-file-range.js"
import type { SplitFileContext } from "./split-context.js"

const TEXT_EXTS = new Set([".md", ".markdown", ".txt"])

function isValidUtf8(bytes: Uint8Array): boolean {
  const b0 = bytes[0]
  const b1 = bytes[1]
  if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) return false
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

function isAudioContentType(contentType: string): boolean {
  return contentType.startsWith("audio/")
}

function mapRemoteError(c: Context, status: number): Response {
  if (status === 400) return c.json({ error: "invalid file request" }, 400)
  if (status === 404) return c.json({ error: "file not found" }, 404)
  if (status === 413) return c.json({ error: "file too large" }, 413)
  if (status === 415) return c.json({ error: "unsupported file type" }, 415)
  if (status === 503) return c.json({ error: "file service unavailable" }, 503)
  if (status === 504) return c.json({ error: "file service timeout" }, 504)
  return c.json({ error: "access denied" }, 403)
}

export async function serveRemoteProjectFile(
  c: Context,
  absolutePath: string,
  split: SplitFileContext,
  contentType: string,
): Promise<Response> {
  const ext = extname(absolutePath).toLowerCase()
  const audio = isAudioContentType(contentType)
  const rangeHeader = c.req.header("Range")
  const hasRange = rangeHeader !== undefined && rangeHeader.trim() !== ""

  if (!audio && hasRange) {
    return c.json({ error: "range not supported for this content type" }, 400)
  }

  let readStart: number | undefined
  let readEnd: number | undefined
  let hasRangeRequest = false
  let fileSize = 0

  if (audio) {
    const stat = await dcFilesStat(split.filesSocket, absolutePath, c.req.raw.signal)
    if (!stat.ok) return mapRemoteError(c, stat.status)
    fileSize = stat.fileSize
    const maxBytes = hasRange ? MAX_AUDIO_FILE_BYTES : MAX_AUDIO_FULL_BYTES
    if (fileSize > maxBytes) {
      return c.json({ error: "file too large" }, 413)
    }
    const parsed = parseBytesRange(rangeHeader, fileSize)
    if (parsed.kind === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${fileSize}`,
          "X-Content-Type-Options": "nosniff",
        },
      })
    }
    if (parsed.kind === "single") {
      hasRangeRequest = true
      readStart = parsed.start
      readEnd = parsed.endInclusive
    }
  }

  const readRequest = {
    path: absolutePath,
    hasRange: hasRangeRequest,
    start: readStart,
    endInclusive: readEnd,
  }
  if (audio) {
    const remote = await dcFilesReadStream(
      split.filesSocket,
      { ...readRequest, mode: "audio" },
      c.req.raw.signal,
    )
    if (!remote.ok) return mapRemoteError(c, remote.status)
    const cap = hasRangeRequest ? MAX_AUDIO_FILE_BYTES : MAX_AUDIO_FULL_BYTES
    if (remote.fileSize > cap || remote.byteLength > cap) {
      await remote.body.cancel()
      return c.json({ error: "file too large" }, 413)
    }
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(remote.byteLength),
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
    }
    if (remote.status === 206) {
      headers["Content-Range"] = `bytes ${remote.start}-${remote.endInclusive}/${remote.fileSize}`
    }
    return new Response(remote.body, { status: remote.status, headers })
  }

  const remote = await dcFilesRead(split.filesSocket, readRequest, {
    maxBytes: MAX_FILE_BYTES,
    signal: c.req.raw.signal,
  })
  if (!remote.ok) return mapRemoteError(c, remote.status)

  let effectiveContentType = contentType
  if (TEXT_EXTS.has(ext)) {
    effectiveContentType = isValidUtf8(remote.bytes)
      ? `${contentType}; charset=utf-8`
      : "application/octet-stream"
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": effectiveContentType,
    "Content-Length": String(remote.bytes.length),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  }
  if (ext === ".svg") {
    baseHeaders["Content-Security-Policy"] = "script-src 'none'; sandbox"
  }

  return new Response(remote.bytes, { status: 200, headers: baseHeaders })
}

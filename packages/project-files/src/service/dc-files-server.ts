import { chmodSync } from "node:fs"
import { createServer } from "node:net"
import { type } from "arktype"
import { browseDirectory } from "../browse.js"
import { launchRootsFromEnv } from "../launch-roots.js"
import {
  CONNECT_TIMEOUT_MS,
  MAX_AUDIO_FULL_BYTES,
  MAX_CONCURRENT_OPS,
  MAX_JSON_BODY_BYTES,
  MAX_STREAM_MS,
  MAX_TEXT_IMAGE_BYTES,
  READ_IDLE_TIMEOUT_MS,
} from "../limits.js"
import { resolveProjectRoots } from "../path.js"
import { assertDecodedPath, filesRequestSchema } from "../protocol.js"
import { prepareProjectFileRead, statProjectFile } from "../read.js"

export type DcFilesServerOpts = {
  socketPath: string
  env: NodeJS.ProcessEnv
  blockedPaths?: string[]
}

function statusFromCode(code: string): number {
  if (code === "forbidden") return 403
  if (code === "not_found") return 404
  if (code === "too_large") return 413
  if (code === "unsupported_type") return 415
  return 400
}

function replyJsonLine(socket: import("node:net").Socket, payload: unknown): void {
  socket.end(`${JSON.stringify(payload)}\n`)
}

type ConcurrencyGate = { activeOps: number }

async function dispatchRequest(
  line: string,
  roots: string[],
  resolvedRoots: Awaited<ReturnType<typeof resolveProjectRoots>>,
  opts: DcFilesServerOpts,
  socket: import("node:net").Socket,
  gate: ConcurrencyGate,
): Promise<void> {
  if (gate.activeOps >= MAX_CONCURRENT_OPS) {
    replyJsonLine(socket, { error: "too many concurrent operations", status: 503 })
    return
  }
  gate.activeOps++
  let released = false
  const release = () => {
    if (released) return
    released = true
    gate.activeOps--
  }

  const teardownRead = (prep: {
    stream: import("node:stream").Readable
    closeStream: () => void
  }) => {
    prep.stream.removeAllListeners()
    prep.closeStream()
  }

  try {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      replyJsonLine(socket, { error: "invalid json", status: 400 })
      release()
      return
    }
    const req = filesRequestSchema(parsed)
    if (req instanceof type.errors) {
      replyJsonLine(socket, { error: "invalid request", status: 400 })
      release()
      return
    }
    const pathErr = assertDecodedPath(req.path)
    if (pathErr !== undefined) {
      replyJsonLine(socket, { error: pathErr, status: 400 })
      release()
      return
    }

    if (req.op === "browse") {
      const res = await browseDirectory({
        projectRoots: roots,
        path: req.path,
        showHidden: req.showHidden === true,
        lexicalPath: true,
        blockedPaths: opts.blockedPaths,
        resolvedRoots,
      })
      if (!res.ok) {
        replyJsonLine(socket, { error: res.code, status: statusFromCode(res.code) })
        release()
        return
      }
      replyJsonLine(socket, { status: 200, body: { path: res.path, entries: res.entries } })
      release()
      return
    }

    if (req.op === "stat") {
      const st = await statProjectFile(req.path, roots, opts.blockedPaths, resolvedRoots)
      if (!st.ok) {
        replyJsonLine(socket, { error: st.code, status: statusFromCode(st.code) })
        release()
        return
      }
      replyJsonLine(socket, { status: 200, fileSize: st.size })
      release()
      return
    }

    if (req.op === "read") {
      const hasRange = req.start !== undefined || req.endInclusive !== undefined
      if (hasRange && (req.start === undefined || req.endInclusive === undefined)) {
        replyJsonLine(socket, { error: "incomplete range", status: 400 })
        release()
        return
      }
      const mode = req.mode === "audio" ? "audio" : "default"
      const prep = await prepareProjectFileRead({
        path: req.path,
        projectRoots: roots,
        blockedPaths: opts.blockedPaths,
        rangeStart: req.start,
        rangeEndInclusive: req.endInclusive,
        hasRangeHeader: hasRange,
        maxFullBytes: mode === "audio" ? MAX_AUDIO_FULL_BYTES : MAX_TEXT_IMAGE_BYTES,
        resolvedRoots,
      })
      if (!prep.ok) {
        replyJsonLine(socket, { error: prep.code, status: statusFromCode(prep.code) })
        release()
        return
      }

      if (socket.destroyed) {
        teardownRead(prep)
        release()
        return
      }

      const is206 = hasRange
      const header = {
        status: is206 ? 206 : 200,
        fileSize: prep.fileSize,
        byteLength: prep.readLength,
        start: is206 ? prep.readStart : undefined,
        endInclusive: is206 ? prep.readStart + prep.readLength - 1 : undefined,
      }
      socket.write(`${JSON.stringify(header)}\n`)
      socket.setTimeout(READ_IDLE_TIMEOUT_MS)

      const maxStreamTimer = setTimeout(() => {
        teardownRead(prep)
        socket.destroy()
        release()
      }, MAX_STREAM_MS)

      const finishRead = () => {
        clearTimeout(maxStreamTimer)
        prep.closeStream()
        socket.end()
        release()
      }

      const abortRead = () => {
        clearTimeout(maxStreamTimer)
        teardownRead(prep)
        if (!socket.destroyed) socket.destroy()
        release()
      }

      socket.once("close", abortRead)
      socket.once("error", abortRead)

      prep.stream.on("data", (chunk) => {
        socket.setTimeout(READ_IDLE_TIMEOUT_MS)
        if (!socket.write(chunk)) {
          prep.stream.pause()
          socket.once("drain", () => prep.stream.resume())
        }
      })
      prep.stream.on("error", () => {
        socket.removeListener("close", abortRead)
        socket.removeListener("error", abortRead)
        clearTimeout(maxStreamTimer)
        teardownRead(prep)
        socket.destroy()
        release()
      })
      prep.stream.on("end", () => {
        socket.removeListener("close", abortRead)
        socket.removeListener("error", abortRead)
        finishRead()
      })
      return
    }

    replyJsonLine(socket, { error: "unknown op", status: 400 })
    release()
  } catch {
    replyJsonLine(socket, { error: "internal", status: 500 })
    release()
  }
}

export async function startDcFilesServer(
  opts: DcFilesServerOpts,
): Promise<{ close: () => Promise<void> }> {
  const roots = launchRootsFromEnv(opts.env)
  if (roots.length === 0) {
    throw new Error("dc-files: DC_LAUNCHER_CWD_ROOTS is required")
  }
  const resolvedRoots = await resolveProjectRoots(roots)
  const gate: ConcurrencyGate = { activeOps: 0 }

  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy())
    socket.on("timeout", () => socket.destroy())
    socket.setTimeout(CONNECT_TIMEOUT_MS)
    let buffer = Buffer.alloc(0)

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > MAX_JSON_BODY_BYTES) {
        replyJsonLine(socket, { error: "payload too large", status: 413 })
        return
      }
      const nl = buffer.indexOf("\n")
      if (nl === -1) return
      socket.off("data", onData)
      const line = buffer.subarray(0, nl).toString("utf8")
      void dispatchRequest(line, roots, resolvedRoots, opts, socket, gate)
    }

    socket.on("data", onData)
  })

  await new Promise<void>((resolve, reject) => {
    server.listen(opts.socketPath, () => {
      try {
        chmodSync(opts.socketPath, 0o660)
      } catch {
        /* socket may inherit mode from directory */
      }
      resolve()
    })
    server.on("error", reject)
  })

  return {
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      }),
  }
}

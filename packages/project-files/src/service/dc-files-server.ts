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
  MAX_TEXT_IMAGE_BYTES,
  READ_IDLE_TIMEOUT_MS,
} from "../limits.js"
import { assertDecodedPath, filesRequestSchema } from "../protocol.js"
import { prepareProjectFileRead, statProjectFile } from "../read.js"

export type DcFilesServerOpts = {
  socketPath: string
  env: NodeJS.ProcessEnv
  blockedPaths?: string[]
}

let activeOps = 0

function statusFromCode(code: string): number {
  if (code === "forbidden") return 403
  if (code === "not_found") return 404
  if (code === "too_large") return 413
  if (code === "unsupported_type") return 415
  return 400
}

export async function startDcFilesServer(
  opts: DcFilesServerOpts,
): Promise<{ close: () => Promise<void> }> {
  const roots = launchRootsFromEnv(opts.env)
  if (roots.length === 0) {
    throw new Error("dc-files: DC_LAUNCHER_CWD_ROOTS is required")
  }

  const server = createServer((socket) => {
    socket.setTimeout(CONNECT_TIMEOUT_MS)
    let buffer = Buffer.alloc(0)

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > MAX_JSON_BODY_BYTES) {
        socket.end(`${JSON.stringify({ error: "payload too large", status: 413 })}\n`)
        socket.destroy()
        return
      }
      const nl = buffer.indexOf("\n")
      if (nl === -1) return
      socket.off("data", onData)
      const line = buffer.subarray(0, nl).toString("utf8")
      void dispatchRequest(line, roots, opts, socket)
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

async function dispatchRequest(
  line: string,
  roots: string[],
  opts: DcFilesServerOpts,
  socket: import("node:net").Socket,
): Promise<void> {
  if (activeOps >= MAX_CONCURRENT_OPS) {
    socket.end(`${JSON.stringify({ error: "too many concurrent operations", status: 503 })}\n`)
    socket.destroy()
    return
  }
  activeOps++
  const release = () => {
    activeOps--
  }

  try {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      socket.end(`${JSON.stringify({ error: "invalid json", status: 400 })}\n`)
      socket.destroy()
      release()
      return
    }
    const req = filesRequestSchema(parsed)
    if (req instanceof type.errors) {
      socket.end(`${JSON.stringify({ error: "invalid request", status: 400 })}\n`)
      socket.destroy()
      release()
      return
    }
    const pathErr = assertDecodedPath(req.path)
    if (pathErr !== undefined) {
      socket.end(`${JSON.stringify({ error: pathErr, status: 400 })}\n`)
      socket.destroy()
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
      })
      if (!res.ok) {
        socket.end(`${JSON.stringify({ error: res.code, status: statusFromCode(res.code) })}\n`)
        socket.destroy()
        release()
        return
      }
      socket.end(
        `${JSON.stringify({ status: 200, body: { path: res.path, entries: res.entries } })}\n`,
      )
      socket.destroy()
      release()
      return
    }

    if (req.op === "stat") {
      const st = await statProjectFile(req.path, roots, opts.blockedPaths)
      if (!st.ok) {
        socket.end(
          `${JSON.stringify({ error: st.code, status: statusFromCode(st.code) })}\n`,
        )
        socket.destroy()
        release()
        return
      }
      socket.end(`${JSON.stringify({ status: 200, fileSize: st.size })}\n`)
      socket.destroy()
      release()
      return
    }

    if (req.op === "read") {
      const hasRange = req.start !== undefined || req.endInclusive !== undefined
      if (hasRange && (req.start === undefined || req.endInclusive === undefined)) {
        socket.end(`${JSON.stringify({ error: "incomplete range", status: 400 })}\n`)
        socket.destroy()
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
      })
      if (!prep.ok) {
        socket.end(
          `${JSON.stringify({ error: prep.code, status: statusFromCode(prep.code) })}\n`,
        )
        socket.destroy()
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

      prep.stream.on("data", (chunk) => {
        if (!socket.write(chunk)) {
          prep.stream.pause()
          socket.once("drain", () => prep.stream.resume())
        }
      })
      prep.stream.on("error", () => {
        socket.destroy()
        release()
      })
      prep.stream.on("end", () => {
        socket.end()
        release()
      })
      return
    }

    socket.end(`${JSON.stringify({ error: "unknown op", status: 400 })}\n`)
    socket.destroy()
    release()
  } catch {
    socket.end(`${JSON.stringify({ error: "internal", status: 500 })}\n`)
    socket.destroy()
    release()
  }
}
import { connect } from "node:net"
import { CONNECT_TIMEOUT_MS, MAX_JSON_BODY_BYTES } from "../limits.js"

export type BrowseEntry = { name: string; isDir: boolean }

export type BrowseResponse =
  | { ok: true; path: string; entries: BrowseEntry[] }
  | { ok: false; status: number }

export type ReadBody =
  | {
      ok: true
      status: 200 | 206
      fileSize: number
      bytes: Uint8Array
      start?: number
      endInclusive?: number
    }
  | { ok: false; status: number }

function rpcLine(body: object): string {
  return `${JSON.stringify(body)}\n`
}

export async function dcFilesBrowse(
  socketPath: string,
  request: { path: string; showHidden?: boolean },
): Promise<BrowseResponse> {
  return new Promise((resolve, reject) => {
    const payload = {
      op: "browse",
      path: request.path,
      ...(request.showHidden === true ? { showHidden: true } : {}),
    }
    const line = rpcLine(payload)
    const socket = connect({ path: socketPath }, () => {
      socket.write(line)
    })
    const chunks: Buffer[] = []
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        socket.destroy()
        resolve({ ok: false, status: 504 })
      }
    }, CONNECT_TIMEOUT_MS)

    socket.on("error", (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })

    socket.on("data", (chunk) => {
      chunks.push(chunk)
      const buf = Buffer.concat(chunks)
      const nl = buf.indexOf("\n")
      if (nl === -1) {
        if (buf.length > MAX_JSON_BODY_BYTES) {
          socket.destroy()
          if (!settled) {
            settled = true
            clearTimeout(timer)
            resolve({ ok: false, status: 413 })
          }
        }
        return
      }
      const line = buf.subarray(0, nl).toString("utf8")
      socket.destroy()
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(line) as {
          status?: number
          body?: { path: string; entries: BrowseEntry[] }
        }
        if (parsed.status === 200 && parsed.body) {
          resolve({ ok: true, path: parsed.body.path, entries: parsed.body.entries })
          return
        }
        resolve({ ok: false, status: parsed.status ?? 503 })
      } catch {
        resolve({ ok: false, status: 502 })
      }
    })

  })
}

export async function dcFilesStat(
  socketPath: string,
  path: string,
): Promise<{ ok: true; fileSize: number } | { ok: false; status: number }> {
  return new Promise((resolve, reject) => {
    const line = rpcLine({ op: "stat", path })
    const socket = connect({ path: socketPath }, () => {
      socket.write(line)
    })
    const chunks: Buffer[] = []
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        socket.destroy()
        resolve({ ok: false, status: 504 })
      }
    }, CONNECT_TIMEOUT_MS)
    socket.on("error", (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })
    socket.on("data", (chunk) => {
      chunks.push(chunk)
      const buf = Buffer.concat(chunks)
      const nl = buf.indexOf("\n")
      if (nl === -1) return
      const line = buf.subarray(0, nl).toString("utf8")
      socket.destroy()
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        const parsed = JSON.parse(line) as { status: number; fileSize?: number }
        if (parsed.status === 200 && parsed.fileSize !== undefined) {
          resolve({ ok: true, fileSize: parsed.fileSize })
          return
        }
        resolve({ ok: false, status: parsed.status })
      } catch {
        resolve({ ok: false, status: 502 })
      }
    })
  })
}

export async function dcFilesRead(
  socketPath: string,
  request: {
    path: string
    mode?: "default" | "audio"
    start?: number
    endInclusive?: number
    hasRange: boolean
  },
): Promise<ReadBody> {
  return new Promise((resolve, reject) => {
    const payload: Record<string, unknown> = {
      op: "read",
      path: request.path,
      mode: request.mode ?? "default",
    }
    if (request.hasRange) {
      payload.start = request.start
      payload.endInclusive = request.endInclusive
    }
    const line = rpcLine(payload)
    const socket = connect({ path: socketPath }, () => {
      socket.write(line)
    })
    let headerDone = false
    const bodyChunks: Buffer[] = []
    let headerBuf = Buffer.alloc(0)
    let expectedBytes = 0
    let meta:
      | {
          status: 200 | 206
          fileSize: number
          start?: number
          endInclusive?: number
        }
      | undefined
    const timer = setTimeout(() => {
      socket.destroy()
      resolve({ ok: false, status: 504 })
    }, CONNECT_TIMEOUT_MS)

    const finish = (result: ReadBody) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }

    const tryComplete = () => {
      if (!headerDone) return
      const total = bodyChunks.reduce((n, b) => n + b.length, 0)
      if (total < expectedBytes) return
      const joined = Buffer.concat(bodyChunks).subarray(0, expectedBytes)
      if (!meta) {
        finish({ ok: false, status: 502 })
        return
      }
      if (meta.status === 206) {
        finish({
          ok: true,
          status: 206,
          fileSize: meta.fileSize,
          bytes: new Uint8Array(joined),
          start: meta.start,
          endInclusive: meta.endInclusive,
        })
        return
      }
      finish({
        ok: true,
        status: 200,
        fileSize: meta.fileSize,
        bytes: new Uint8Array(joined),
      })
    }

    socket.on("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })

    socket.on("data", (chunk) => {
      if (!headerDone) {
        headerBuf = Buffer.concat([headerBuf, chunk])
        const nl = headerBuf.indexOf("\n")
        if (nl === -1) return
        headerDone = true
        const line = headerBuf.subarray(0, nl).toString("utf8")
        const rest = headerBuf.subarray(nl + 1)
        try {
          const parsed = JSON.parse(line) as {
            status: number
            fileSize?: number
            byteLength?: number
            start?: number
            endInclusive?: number
          }
          if (parsed.status !== 200 && parsed.status !== 206) {
            finish({ ok: false, status: parsed.status })
            return
          }
          expectedBytes = parsed.byteLength ?? 0
          meta = {
            status: parsed.status,
            fileSize: parsed.fileSize ?? 0,
            start: parsed.start,
            endInclusive: parsed.endInclusive,
          }
          if (rest.length > 0) bodyChunks.push(rest)
          tryComplete()
        } catch {
          finish({ ok: false, status: 502 })
          return
        }
      } else {
        bodyChunks.push(chunk)
        tryComplete()
      }
    })

  })
}
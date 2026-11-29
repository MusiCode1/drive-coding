import { Socket } from "node:net"
import { CONNECT_TIMEOUT_MS, MAX_BROWSE_JSON_BYTES, MAX_JSON_BODY_BYTES } from "../limits.js"

export type BrowseEntry = { name: string; isDir: boolean }
type Failure = { ok: false; status: number }

export type BrowseResponse = { ok: true; path: string; entries: BrowseEntry[] } | Failure

type ReadMeta = {
  ok: true
  status: 200 | 206
  fileSize: number
  byteLength: number
  start?: number
  endInclusive?: number
}
type ReadRequest = {
  path: string
  mode?: "default" | "audio"
  start?: number
  endInclusive?: number
  hasRange: boolean
}
export type ReadBody = (ReadMeta & { bytes: Uint8Array }) | Failure
type ReadStreamBody = (ReadMeta & { body: ReadableStream<Uint8Array> }) | Failure
type Header = {
  status?: number
  body?: { path: string; entries: BrowseEntry[] }
  fileSize?: number
  byteLength?: number
  start?: number
  endInclusive?: number
}

function readHeader(
  path: string,
  request: object,
  limit: number,
  signal?: AbortSignal,
): Promise<{ socket: Socket; header: Header; prefix: Buffer } | Failure> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, status: 503 })
      return
    }
    const socket = new Socket()
    let pending = Buffer.alloc(0)
    let finished = false
    const finish = (value: { socket: Socket; header: Header; prefix: Buffer } | Failure) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      socket.off("data", data)
      if ("ok" in value) socket.destroy()
      resolve(value)
    }
    const abort = () => finish({ ok: false, status: 503 })
    const timer = setTimeout(() => finish({ ok: false, status: 504 }), CONNECT_TIMEOUT_MS)
    const data = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      const nl = pending.indexOf("\n")
      if ((nl < 0 ? pending.length : nl) > limit) {
        finish({ ok: false, status: 413 })
        return
      }
      if (nl < 0) return
      socket.pause()
      try {
        const header = JSON.parse(pending.subarray(0, nl).toString("utf8")) as Header
        finish({ socket, header, prefix: pending.subarray(nl + 1) })
      } catch {
        finish({ ok: false, status: 503 })
      }
    }

    socket.on("data", data)
    // Keep the error listener registered through the transition from headers to body.
    socket.on("error", () => finish({ ok: false, status: 503 }))
    socket.once("close", () => finish({ ok: false, status: 503 }))
    signal?.addEventListener("abort", abort, { once: true })
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`))
    try {
      socket.connect({ path })
    } catch {
      finish({ ok: false, status: 503 })
    }
  })
}

export async function dcFilesBrowse(
  socketPath: string,
  request: { path: string; showHidden?: boolean },
): Promise<BrowseResponse> {
  const res = await readHeader(
    socketPath,
    { op: "browse", ...request },
    MAX_BROWSE_JSON_BYTES + 256,
  )
  if ("ok" in res) return res
  res.socket.destroy()
  const { header } = res
  if (header.status === 200 && header.body) {
    return { ok: true, path: header.body.path, entries: header.body.entries }
  }
  return { ok: false, status: header.status ?? 503 }
}

export async function dcFilesStat(
  socketPath: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ ok: true; fileSize: number } | Failure> {
  const res = await readHeader(socketPath, { op: "stat", path }, MAX_JSON_BODY_BYTES, signal)
  if ("ok" in res) return res
  res.socket.destroy()
  const { header } = res
  if (header.status === 200 && header.fileSize !== undefined) {
    return { ok: true, fileSize: header.fileSize }
  }
  return { ok: false, status: header.status ?? 503 }
}

function socketBody(
  socket: Socket,
  prefix: Buffer,
  maxBytes: number,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  let received = 0
  let done = false
  let abort: () => void
  return new ReadableStream({
    start(controller) {
      const finish = (failure?: Error) => {
        if (done) return
        done = true
        signal?.removeEventListener("abort", abort)
        if (failure) controller.error(failure)
        else controller.close()
        socket.destroy()
      }
      const data = (chunk: Buffer) => {
        if (done) return
        received += chunk.length
        if (received > maxBytes) {
          finish(new Error("Project file exceeded its announced length"))
          return
        }
        if (chunk.length) controller.enqueue(new Uint8Array(chunk))
        if (received === maxBytes) finish()
        else if ((controller.desiredSize ?? 0) <= 0) socket.pause()
      }
      abort = () => finish(new Error("Project file request cancelled"))
      socket.on("data", data)
      socket.on("error", (error) => finish(error))
      socket.once("close", () => finish(new Error("Project file stream closed early")))
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      else data(prefix)
    },
    pull() {
      if (!done) socket.resume()
    },
    cancel() {
      done = true
      signal?.removeEventListener("abort", abort)
      socket.destroy()
    },
  })
}

export async function dcFilesReadStream(
  socketPath: string,
  request: ReadRequest,
  signal?: AbortSignal,
): Promise<ReadStreamBody> {
  const payload = {
    op: "read",
    path: request.path,
    mode: request.mode ?? "default",
    ...(request.hasRange ? { start: request.start, endInclusive: request.endInclusive } : {}),
  }
  const res = await readHeader(socketPath, payload, MAX_JSON_BODY_BYTES, signal)
  if ("ok" in res) return res
  const { header, socket, prefix } = res
  const { status, fileSize, byteLength, start, endInclusive } = header
  if (
    (status !== 200 && status !== 206) ||
    fileSize === undefined ||
    byteLength === undefined ||
    !Number.isSafeInteger(fileSize) ||
    !Number.isSafeInteger(byteLength) ||
    byteLength < 0 ||
    byteLength > fileSize
  ) {
    socket.destroy()
    return { ok: false, status: status !== 200 && status !== 206 ? (status ?? 503) : 503 }
  }

  return {
    ok: true,
    status,
    fileSize,
    byteLength,
    start,
    endInclusive,
    body: socketBody(socket, prefix, byteLength, signal),
  }
}

export async function dcFilesRead(
  socketPath: string,
  request: ReadRequest,
  options?: { maxBytes: number; signal?: AbortSignal },
): Promise<ReadBody> {
  const res = await dcFilesReadStream(socketPath, request, options?.signal)
  if (!res.ok) return res
  if (options && res.byteLength > options.maxBytes) {
    await res.body.cancel()
    return { ok: false, status: 413 }
  }
  const { body, ...meta } = res
  try {
    return { ...meta, bytes: new Uint8Array(await new Response(body).arrayBuffer()) }
  } catch {
    return { ok: false, status: 503 }
  }
}

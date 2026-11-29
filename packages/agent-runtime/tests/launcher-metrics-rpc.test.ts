import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { callLauncherMetrics } from "../src/client/platform/launcher-metrics-rpc.js"

let server: Server | undefined

afterEach(() => {
  server?.close()
  server = undefined
})

describe("launcher-metrics-rpc", () => {
  it("returns timeout when peer is slow", async () => {
    const path = join(tmpdir(), `metrics-slow-${process.pid}.sock`)
    server = createServer((sock) => {
      sock.on("data", () => {
        /* deliberate silence */
      })
    })
    await new Promise<void>((r) => server!.listen(path, r))
    const res = await callLauncherMetrics(path, { op: "metrics", agentIds: [] }, { deadlineMs: 80 })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe("timeout")
  })

  it("closes a peer sending 300 KiB without a complete frame", async () => {
    const path = join(tmpdir(), `metrics-big-${process.pid}.sock`)
    server = createServer((sock) => {
      sock.on("error", () => {})
      sock.on("data", () => sock.write(Buffer.alloc(300 * 1024, 65)))
    })
    await new Promise<void>((resolve) => server!.listen(path, resolve))
    expect(await callLauncherMetrics(path, { op: "metrics", agentIds: [] })).toEqual({
      ok: false,
      error: "limit",
    })
  })

  it("coalesces response under byte cap", async () => {
    const path = join(tmpdir(), `metrics-ok-${process.pid}.sock`)
    server = createServer((sock) => {
      sock.on("data", () => {
        sock.write(`${JSON.stringify({ ok: true, sampledAt: 1, agents: [], truncated: false })}\n`)
      })
    })
    await new Promise<void>((r) => server!.listen(path, r))
    const res = await callLauncherMetrics(path, { op: "metrics", agentIds: [] })
    expect(res.ok).toBe(true)
  })
})

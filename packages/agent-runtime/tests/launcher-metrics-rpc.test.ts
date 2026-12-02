import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { callLauncherMetrics } from "../src/client/platform/launcher-metrics-rpc.js"

let server: Server | undefined

afterEach(() => {
  server?.close()
  server = undefined
})

describe("launcher-metrics-rpc", () => {
  it("keeps a Bun process alive after the launcher socket disappears", () => {
    const module = fileURLToPath(
      new URL("../src/client/platform/launcher-metrics-rpc.ts", import.meta.url),
    )
    const missing = join(tmpdir(), `missing-launcher-${randomUUID()}.sock`)
    const script = `
      import { callLauncherMetrics } from ${JSON.stringify(module)};
      const response = await callLauncherMetrics(${JSON.stringify(missing)}, { op: "metrics", agentIds: [] });
      await Bun.sleep(75);
      console.log(JSON.stringify(response));
    `
    const child = spawnSync("bun", ["-e", script], { encoding: "utf8", timeout: 3000 })
    expect(child.status, child.stderr).toBe(0)
    expect(JSON.parse(child.stdout)).toEqual({ ok: false, error: "unsupported" })
  })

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

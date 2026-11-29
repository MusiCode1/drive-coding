import { mkdirSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createServer, type Server } from "node:net"
import { decideAfterProbe } from "@drive-coding/agent-runtime/client"
import { listenUnix } from "@drive-coding/acp-wire/node"
import { agentSocketPath, probeAgentSocket } from "@drive-coding/agent-runtime/sockets"
import {
  type LauncherControlResponse,
  type LauncherControlRequest,
} from "../../agent-runtime/src/client/control-protocol.js"

export type MockLauncher = {
  server: Server
  registry: Map<string, string>
  sockets: Map<string, { close: () => void }>
  close: () => Promise<void>
}

export async function startMockLauncher(
  controlSocket: string,
  deploymentDir: string,
): Promise<MockLauncher> {
  mkdirSync(deploymentDir, { recursive: true })
  mkdirSync(dirname(controlSocket), { recursive: true })
  try {
    unlinkSync(controlSocket)
  } catch {
    // fresh
  }

  const registry = new Map<string, string>()
  const sockets = new Map<string, { close: () => void }>()
  const queues = new Map<string, Promise<void>>()

  function withQueue(agentId: string, fn: () => Promise<LauncherControlResponse>) {
    const prior = queues.get(agentId) ?? Promise.resolve()
    const next = prior.catch(() => {}).then(fn)
    queues.set(
      agentId,
      next.then(
        () => {},
        () => {},
      ),
    )
    return next
  }

  const server = createServer((sock) => {
    let buf = ""
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      if (buf.length > 64 * 1024) {
        sock.write(`${JSON.stringify({ ok: false, error: "request too large" })}\n`, () =>
          sock.end(),
        )
        return
      }
      const i = buf.indexOf("\n")
      if (i === -1) return
      const line = buf.slice(0, i)
      void handle(line)
        .then((res) => sock.write(`${JSON.stringify(res)}\n`, () => sock.end()))
        .catch(() => {
          sock.write(`${JSON.stringify({ ok: false, error: "handler error" })}\n`, () => sock.end())
        })
    })

    async function handle(line: string): Promise<LauncherControlResponse> {
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        return { ok: false, error: "invalid JSON" }
      }
      const req = raw as LauncherControlRequest & Record<string, unknown>
      if (req.op === "ping") return { ok: true }
      if (req.op === "stop") {
        if (typeof req.agentId !== "string") return { ok: false, error: "invalid stop" }
        return withQueue(req.agentId, async () => {
          const invocationId = registry.get(req.agentId)
          if (invocationId === undefined) return { ok: false, error: "unknown agent" }
          sockets.get(req.agentId)?.close()
          sockets.delete(req.agentId)
          registry.delete(req.agentId)
          try {
            unlinkSync(agentSocketPath(deploymentDir, req.agentId))
          } catch {
            // gone
          }
          return { ok: true, invocationId, unit: `dc-agent@${req.agentId}` }
        })
      }
      if (req.op === "launch") {
        if ("forwardedEnv" in req) return { ok: false, error: "forwarded env not accepted" }
        return withQueue(req.agentId, async () => {
          const socketPath = agentSocketPath(deploymentDir, req.agentId)
          const probe = await probeAgentSocket(socketPath)
          const decision = decideAfterProbe(probe, req.intent)
          if (req.intent === "attachOnly") {
            if (decision.action === "attached" && registry.has(req.agentId)) {
              const invocationId = registry.get(req.agentId)
              return { ok: true, outcome: "attached", invocationId, unit: `dc-agent@${req.agentId}` }
            }
            if (decision.action === "gone") return { ok: true, outcome: "gone" }
            return { ok: false, error: decision.reason }
          }
          if (decision.action === "attached") {
            if (!registry.has(req.agentId)) {
              return { ok: false, error: "socket present without launcher ownership" }
            }
            return {
              ok: true,
              outcome: "attached",
              invocationId: registry.get(req.agentId),
              unit: `dc-agent@${req.agentId}`,
            }
          }
          if (decision.action === "failed") return { ok: false, error: decision.reason }

          const invocationId = `inv-${req.agentId.slice(0, 8)}`
          registry.set(req.agentId, invocationId)
          const existing = sockets.get(req.agentId)
          existing?.close()
          const handle = await listenUnix(socketPath)
          handle.onPing(() => ({
            agentId: req.agentId,
            cliKind: req.cliKind,
            cwd: req.cwd,
            pid: process.pid,
            cliPid: process.pid,
            mode: "pipe" as const,
            startedAt: new Date().toISOString(),
            hasOwner: false,
          }))
          sockets.set(req.agentId, { close: () => handle.close() })
          const registryPath = join(deploymentDir, "..", "launcher-state", "registry", `${req.agentId}.json`)
          mkdirSync(dirname(registryPath), { recursive: true })
          writeFileSync(
            registryPath,
            `${JSON.stringify({ agentId: req.agentId, invocationId, unit: `dc-agent@${req.agentId}` })}\n`,
          )
          return { ok: true, outcome: "launched", invocationId, unit: `dc-agent@${req.agentId}` }
        })
      }
      return { ok: false, error: "unknown op" }
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.listen(controlSocket, () => resolve())
    server.on("error", reject)
  })

  return {
    server,
    registry,
    sockets,
    close: async () => {
      for (const s of sockets.values()) s.close()
      sockets.clear()
      await new Promise<void>((r) => server.close(() => r()))
      try {
        unlinkSync(controlSocket)
      } catch {
        // ignore
      }
    },
  }
}
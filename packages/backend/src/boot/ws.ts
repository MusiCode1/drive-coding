/**
 * boot/ws.ts — WebSocket handlers + upgrade router (C3 pure extraction).
 */

import type { ServerMessage } from "@drive-coding/core"
import { createLogger } from "@drive-coding/core/log"
import type { ServerType } from "@hono/node-server"
import type { Hono } from "hono"
import { WebSocket, WebSocketServer } from "ws"
import { safeUrlPathname } from "../delivery/url-safe.js"
import { createAgentWsHandler } from "../delivery/ws-agent.js"
import { createEchoWsHandler } from "../delivery/ws-echo.js"
import { createTerminalWsHandler, rejectUpgrade } from "../delivery/ws-terminal.js"
import { SCOPE_DENIED_BODY, whenScopedWriteAllowed } from "../scope-write.js"
import { registerConnectionRoute } from "../session-host/http/index.js"
import type { PatchesBroadcaster } from "../session-host/patches-broadcaster.js"
import { TERMINAL_MAX_CONTROL_BYTES, TERMINAL_WS_BUSY } from "../terminal/constants.js"
import type { BootDeps } from "./deps.js"

const log = createLogger("backend.server")
const procLog = createLogger("backend.process")

export type WsStack = {
  echoWss: WebSocketServer
  agentWss: WebSocketServer
  terminalWss: WebSocketServer
  broadcastConfigChanged: (changed?: string[]) => void
  wireRoutes: (app: Hono, deps: BootDeps) => void
  attachUpgradeHandler: (httpServer: ServerType) => void
}

/** Creates WS servers + broadcast fn (safe to pass to buildApp before routes are wired). */
export function createWsStack(): WsStack {
  const echoWss = new WebSocketServer({ noServer: true })
  const agentWss = new WebSocketServer({ noServer: true })
  const terminalWss = new WebSocketServer({
    noServer: true,
    maxPayload: TERMINAL_MAX_CONTROL_BYTES,
  })

  echoWss.on("error", (err) => procLog.warn({ src: "echoWss", err }, "wss error"))
  agentWss.on("error", (err) => procLog.warn({ src: "agentWss", err }, "wss error"))
  terminalWss.on("error", (err) => procLog.warn({ src: "terminalWss", err }, "wss error"))

  let terminalWs: ReturnType<typeof createTerminalWsHandler> | undefined

  function broadcastConfigChanged(changed: string[] = []): void {
    const payload: ServerMessage = { type: "config_changed", timestamp: Date.now(), changed }
    const msg = JSON.stringify(payload)
    for (const client of echoWss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg)
      }
    }
  }

  function wireRoutes(app: Hono, deps: BootDeps): void {
    const { orchestrator, connectionRegistry, agentSessionRegistry, evictionController } = deps

    const echoHandler = createEchoWsHandler()
    const agentWs = createAgentWsHandler({
      orchestrator,
      connectionRegistry,
      sessionHostRegistry: agentSessionRegistry,
      evictionController,
    })
    terminalWs = createTerminalWsHandler({
      terminal: deps.terminalRegistry,
      access: deps.terminalAccess,
      env: deps.env,
    })
    const onAgentConnect = agentWs.onConnect
    app.use("/api/agents/:id/connection", (c, next) => {
      if (c.req.method !== "DELETE") return next()
      return whenScopedWriteAllowed((name) => c.req.header(name), {
        targetId: c.req.param("id"),
        verb: "detach",
        registry: deps.registry,
        sessionRegistry: agentSessionRegistry,
      }).then(async (allowed) => {
        if (allowed) return next()
        return c.json(SCOPE_DENIED_BODY, 403)
      })
    })
    registerConnectionRoute(app, connectionRegistry, {
      beforeRemoveConnection(agentId, connectionId) {
        const row = connectionRegistry
          .listHttpConnectionIds(agentId)
          .find((candidate) => candidate.connectionId === connectionId)
        if (row?.stream !== undefined) {
          agentSessionRegistry
            .getBroadcaster(agentId)
            ?.unsubscribe(row.stream as Parameters<PatchesBroadcaster["unsubscribe"]>[0])
        }
      },
      closeLiveSocket: agentWs.closeLiveSocket,
    })

    echoWss.on("connection", (ws) => {
      echoHandler(ws)
    })

    agentWss.on("connection", (ws, req) => {
      const pathname = safeUrlPathname(req.url)
      if (pathname === null) {
        ws.close()
        return
      }
      const match = pathname.match(/^\/ws\/agent\/([^/]+)$/)
      const agentId = match?.[1] ?? ""
      let connectionId: string | undefined
      try {
        connectionId =
          new URL(req.url ?? "", "http://localhost").searchParams.get("connectionId") ?? undefined
      } catch {
        connectionId = undefined
      }

      onAgentConnect(ws, agentId, connectionId).catch((err) => {
        ws.close(1011, "internal error")
        procLog.error({ err, agentId }, "onAgentConnect async error")
      })
    })
  }

  function attachUpgradeHandler(httpServer: ServerType): void {
    httpServer.on("upgrade", (req, socket, head) => {
      const pathname = safeUrlPathname(req.url)
      if (pathname === null) {
        log.warn({ url: req.url }, "upgrade: malformed request-target — destroying socket")
        socket.destroy()
        return
      }

      if (pathname === "/ws/echo") {
        echoWss.handleUpgrade(req, socket, head, (ws) => {
          echoWss.emit("connection", ws, req)
        })
        return
      }

      if (pathname.startsWith("/ws/agent/")) {
        agentWss.handleUpgrade(req, socket, head, (ws) => {
          agentWss.emit("connection", ws, req)
        })
        return
      }

      const termMatch = pathname.match(/^\/ws\/terminal\/([^/]+)$/)
      if (termMatch) {
        const id = termMatch[1] ?? ""
        const handler = terminalWs
        if (!handler) {
          rejectUpgrade(socket, 503, "terminal ws not ready")
          return
        }
        void handler
          .authenticateUpgrade(req, id)
          .then((gate) => {
            if (!gate.ok) {
              rejectUpgrade(socket, gate.status, gate.message)
              return
            }
            terminalWss.handleUpgrade(req, socket, head, (ws) => {
              if (handler.isBusy(id)) {
                ws.close(TERMINAL_WS_BUSY, "busy")
                return
              }
              handler.attach(ws, id, gate.auth)
            })
          })
          .catch(() => {
            rejectUpgrade(socket, 500, "internal error")
          })
        return
      }

      socket.destroy()
    })
  }

  return {
    echoWss,
    agentWss,
    terminalWss,
    broadcastConfigChanged,
    wireRoutes,
    attachUpgradeHandler,
  }
}

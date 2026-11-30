/**
 * boot/ws.ts — WebSocket handlers + upgrade router (C3 pure extraction).
 */

import type { ServerMessage } from "@drive-coding/core"
import { createLogger } from "@drive-coding/core/log"
import { viewerWsPathPrefix } from "@drive-coding/core/session"
import type { ServerType } from "@hono/node-server"
import type { Hono } from "hono"
import { WebSocket, WebSocketServer } from "ws"
import { safeUrlPathname } from "../delivery/url-safe.js"
import { createEchoWsHandler } from "../delivery/ws-echo.js"
import { createSessionWsHandler } from "../delivery/ws-session-pipe.js"
import { SCOPE_DENIED_BODY, whenScopedWriteAllowed } from "../scope-write.js"
import { registerViewerDetachRoute } from "../session-host/http/index.js"
import type { BootDeps } from "./deps.js"

const log = createLogger("backend.server")
const procLog = createLogger("backend.process")

export type WsStack = {
  echoWss: WebSocketServer
  sessionWss: WebSocketServer
  stop: () => void
  broadcastConfigChanged: (changed?: string[]) => void
  wireRoutes: (app: Hono, deps: BootDeps) => void
  attachUpgradeHandler: (httpServer: ServerType) => void
}

/** Creates WS servers + broadcast fn (safe to pass to buildApp before routes are wired). */
export function createWsStack(): WsStack {
  const echoWss = new WebSocketServer({ noServer: true })
  const sessionWss = new WebSocketServer({ noServer: true })
  let sessionHandler: ReturnType<typeof createSessionWsHandler> | undefined

  echoWss.on("error", (err) => procLog.warn({ src: "echoWss", err }, "wss error"))
  sessionWss.on("error", (err) => procLog.warn({ src: "sessionWss", err }, "wss error"))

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
    const { connectionRegistry, agentSessionRegistry } = deps

    const sessionWs = createSessionWsHandler({
      agentSessionRegistry,
      connectionRegistry,
      agentRegistry: deps.registry,
    })
    sessionHandler = sessionWs
    sessionWss.on("connection", (ws, req) => {
      void sessionWs.onConnect(ws, req).catch((err) => {
        ws.close(4500)
        procLog.error({ err }, "session WebSocket connection failed")
      })
    })

    const echoHandler = createEchoWsHandler()
    registerViewerDetachRoute(
      app,
      connectionRegistry,
      (c) =>
        whenScopedWriteAllowed((name) => c.req.header(name), {
          targetId: c.req.param("id"),
          verb: "detach",
          registry: deps.registry,
          sessionRegistry: agentSessionRegistry,
        }),
      SCOPE_DENIED_BODY,
    )

    echoWss.on("connection", (ws) => {
      echoHandler(ws)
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

      if (viewerWsPathPrefix(pathname) !== undefined) {
        sessionWss.handleUpgrade(req, socket, head, (ws) => {
          sessionWss.emit("connection", ws, req)
        })
        return
      }

      socket.destroy()
    })
  }

  return {
    echoWss,
    sessionWss,
    stop: () => sessionHandler?.stop(),
    broadcastConfigChanged,
    wireRoutes,
    attachUpgradeHandler,
  }
}

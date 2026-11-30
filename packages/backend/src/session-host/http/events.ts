import { randomUUID } from "node:crypto"
import { serializeFrame } from "@drive-coding/core/session"
import type { HttpBindings } from "@hono/node-server"
import type { Hono } from "hono"
import { stream } from "hono/streaming"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { ConnectionRegistry } from "../../acp/connection-registry.js"
import { parseSnapshotMode } from "../channel/snapshot-mode.js"
import { openViewer } from "../channel/viewer-stream.js"
import type { AgentSessionRegistry } from "../registry.js"
import { CONNECTION_ID_HEADER, VIEWER_ID_HEADER } from "./connection-id.js"
import { INVALID_VIEWER_ID, readHttpViewerId } from "./viewer-id.js"

export type RegisterEventsRouteOptions = {
  /** @internal For testing — override the keepalive timer's scheduler. */
  _setInterval?: typeof setInterval
  /** @internal For testing — override the keepalive timer's cancel. */
  _clearInterval?: typeof clearInterval
}

/** GET /api/agents/:id/events */
export function registerEventsRoute(
  app: Hono,
  registry: AgentSessionRegistry,
  connectionRegistry: ConnectionRegistry,
  opts: RegisterEventsRouteOptions = {},
): void {
  const timers = {
    setInterval(fn: () => void, ms: number) {
      return (opts._setInterval ?? setInterval)(fn, ms)
    },
    clearInterval(id: unknown) {
      ;(opts._clearInterval ?? clearInterval)(id as ReturnType<typeof setInterval>)
    },
  }

  app.get("/api/agents/:id/events", async (c) => {
    const agentId = c.req.param("id")
    const epoch = c.req.query("epoch")
    const snapshotMode = parseSnapshotMode(c.req.query("snapshot"))
    if (snapshotMode === "invalid") {
      return c.json({ error: "invalid snapshot mode" }, 400)
    }
    const identity = readHttpViewerId(c)
    if (!identity.ok) return c.json(INVALID_VIEWER_ID, 400)
    const viewerId = identity.viewerId ?? randomUUID()

    // Preserve legacy serialization errors before creating a host or a subscription.
    const identityHeaders = new Headers({ [CONNECTION_ID_HEADER]: viewerId })
    identityHeaders.set(VIEWER_ID_HEADER, viewerId)
    const requestSignal = c.req.raw.signal
    const socket = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket
    let disconnected = false
    let abortStream: (() => void) | undefined
    let streaming = false

    function disconnect(): void {
      disconnected = true
      abortStream?.()
    }

    function removeListeners(): void {
      requestSignal.removeEventListener("abort", disconnect)
      socket?.off("close", disconnect)
    }

    // Hono's request signal follows ServerResponse.close, which Bun can omit.
    // Observe the incoming socket while opening the host and while streaming.
    requestSignal.addEventListener("abort", disconnect, { once: true })
    socket?.once("close", disconnect)
    try {
      if (requestSignal.aborted || socket?.destroyed) return c.body(null, 204)
      const viewer = await openViewer(
        { registry, connectionRegistry, timers },
        {
          agentId,
          viewerId,
          via: "http",
          clientEpoch: epoch === undefined ? undefined : Number(epoch),
          snapshot: snapshotMode,
        },
      )
      if (disconnected || requestSignal.aborted || socket?.destroyed) return c.body(null, 204)
      if (!viewer.ok) {
        const { body, status } = viewer.response
        return c.json(body, status as ContentfulStatusCode)
      }

      c.header("Content-Type", "text/event-stream")
      c.header("Cache-Control", "no-cache")
      c.header("Connection", "keep-alive")
      for (const [name, value] of identityHeaders) c.header(name, value)
      const response = stream(c, async (s) => {
        // Abort the writer as well so a blocked SSE write can finish unwinding.
        abortStream = () => s.abort()
        try {
          s.onAbort(viewer.cancel)
          await viewer.run({
            async write(frame) {
              await s.write(serializeFrame(frame))
            },
          })
        } finally {
          removeListeners()
        }
      })
      streaming = true
      return response
    } finally {
      if (!streaming) removeListeners()
    }
  })
}

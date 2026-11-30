import { randomUUID } from "node:crypto"
import { serializeFrame } from "@drive-coding/core/session"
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
    if (!viewer.ok) {
      const { body, status } = viewer.response
      return c.json(body, status as ContentfulStatusCode)
    }

    c.header("Content-Type", "text/event-stream")
    c.header("Cache-Control", "no-cache")
    c.header("Connection", "keep-alive")
    for (const [name, value] of identityHeaders) c.header(name, value)
    return stream(c, async (s) => {
      s.onAbort(viewer.cancel)
      if (c.req.raw.signal.aborted) viewer.cancel()
      await viewer.run({
        async write(frame) {
          await s.write(serializeFrame(frame))
        },
      })
    })
  })
}

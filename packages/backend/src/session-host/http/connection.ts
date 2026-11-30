import type { Context, Hono } from "hono"
import type { ConnectionRegistry } from "../../acp/connection-registry.js"
import { INVALID_VIEWER_ID, readHttpViewerId } from "./viewer-id.js"

export function registerViewerDetachRoute(
  app: Hono,
  connectionRegistry: ConnectionRegistry,
  canDetach: (c: Context, agentId: string) => Promise<boolean>,
  deniedBody: { error: string },
): void {
  async function detach(c: Context, agentId: string): Promise<Response> {
    if (!(await canDetach(c, agentId))) return c.json(deniedBody, 403)

    const identity = readHttpViewerId(c)
    if (!identity.ok) return c.json(INVALID_VIEWER_ID, 400)
    if (!connectionRegistry.get(agentId)) return c.body(null, 404)

    if (identity.viewerId !== undefined) {
      connectionRegistry.detachViewer(agentId, identity.viewerId)
    }
    return c.body(null, 204)
  }

  app.delete("/api/agents/:id/viewer", (c) => detach(c, c.req.param("id")))
  app.delete("/api/agents/:id/connection", (c) => detach(c, c.req.param("id")))
}

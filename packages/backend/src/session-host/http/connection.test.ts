/**
 * connection.test.ts — DELETE /api/agents/:id/connection (slice connection-set C0).
 */

import { Hono } from "hono"
import { describe, expect, it, vi } from "vitest"
import type { ConnectionRegistry } from "../../acp/connection-registry.js"
import { registerViewerDetachRoute } from "./connection.js"
import { CONNECTION_ID_HEADER } from "./connection-id.js"

function makeReg(overrides: Partial<ConnectionRegistry> = {}): ConnectionRegistry {
  return {
    get: vi.fn(() => ({}) as never),
    detachViewer: vi.fn(),
    attachViewer: vi.fn(),
    touchViewer: vi.fn(),
    clearViewers: vi.fn(),
    getViewerCount: vi.fn(() => 0),
    connect: vi.fn(),
    getCwd: vi.fn(),
    getCharter: vi.fn(() => undefined),
    consumeCharter: vi.fn(() => undefined),
    getCliKind: vi.fn(),
    list: vi.fn(() => []),
    isAttached: vi.fn(() => false),
    getEpoch: vi.fn(() => 0),
    getRuntimeInfo: vi.fn(() => null),
    getLastSeenAt: vi.fn(() => null),
    listHttpViewers: vi.fn(() => []),
    listViewerRows: vi.fn(() => []),
    close: vi.fn(),
    onCrash: vi.fn(() => () => {}),
    ...overrides,
  }
}

describe("DELETE /api/agents/:id/connection", () => {
  it("returns 404 when agent is not in connection registry", async () => {
    const reg = makeReg({ get: vi.fn(() => undefined) })
    const app = new Hono()
    registerViewerDetachRoute(app, reg, async () => true, { error: "scope-denied" })

    const res = await app.request("/api/agents/missing/connection", { method: "DELETE" })
    expect(res.status).toBe(404)
  })

  it("returns 204 and removes row when header present", async () => {
    const detachViewer = vi.fn()
    const reg = makeReg({ detachViewer })
    const app = new Hono()
    registerViewerDetachRoute(app, reg, async () => true, { error: "scope-denied" })

    const res = await app.request("/api/agents/agent-1/connection", {
      method: "DELETE",
      headers: { [CONNECTION_ID_HEADER]: "conn-a" },
    })

    expect(res.status).toBe(204)
    expect(detachViewer).toHaveBeenCalledWith("agent-1", "conn-a")
  })

  it("returns 204 no-op when header missing on registered agent", async () => {
    const detachViewer = vi.fn()
    const reg = makeReg({ detachViewer })
    const app = new Hono()
    registerViewerDetachRoute(app, reg, async () => true, { error: "scope-denied" })

    const res = await app.request("/api/agents/agent-1/connection", { method: "DELETE" })
    expect(res.status).toBe(204)
    expect(detachViewer).not.toHaveBeenCalled()
  })
})

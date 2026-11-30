import { Hono } from "hono"
import { describe, expect, it, vi } from "vitest"
import type { AgentSessionRegistry } from "../registry.js"
import { registerPresenceRoute } from "./presence.js"

describe("viewer ID at the presence boundary", () => {
  function setup() {
    const touch = vi.fn()
    const registry = {
      touchViewer: touch,
      getRuntimeInfo: () => null,
    } as unknown as AgentSessionRegistry
    const app = new Hono()
    registerPresenceRoute(app, registry)
    return {
      touch,
      request: (query = "", headers: Record<string, string> = {}) =>
        app.request(`/api/agents/test-viewer-id/presence${query}`, { method: "POST", headers }),
    }
  }

  it.each([
    ["?viewerId=A", {}, "A"],
    ["", { "x-drive-coding-viewer-id": "A" }, "A"],
    [
      "?viewerId=A&connectionId=A",
      { "Acp-Connection-Id": "A", "X-Drive-Coding-Viewer-Id": "A" },
      "A",
    ],
    ["?viewerId=a%2Bb%2520&viewerId=a%2Bb%2520", {}, "a+b%20"],
    ["?viewerId=caf%C3%A9", { "X-Drive-Coding-Viewer-Id": "café" }, "café"],
    ["?connectionId=A&connectionId=B", {}, "A"],
    ["?connectionId=A", { "Acp-Connection-Id": "B" }, "B"],
    ["", { "Acp-Connection-Id": "legacy, opaque" }, "legacy, opaque"],
  ] as const)("touches exactly one viewer for valid input %s %j", async (query, headers, id) => {
    const { request, touch } = setup()
    expect((await request(query, headers)).status).toBe(200)
    expect(touch).toHaveBeenCalledExactlyOnceWith("test-viewer-id", id)
  })

  it.each([
    ["?viewerId=A&connectionId=B", {}],
    ["?viewerId=A", { "Acp-Connection-Id": "B" }],
    ["?connectionId=B", { "X-Drive-Coding-Viewer-Id": "A" }],
    ["", { "Acp-Connection-Id": "B", "X-Drive-Coding-Viewer-Id": "A" }],
    ["?viewerId=A&connectionId=B", { "Acp-Connection-Id": "A" }],
    ["?viewerId=A", { "X-Drive-Coding-Viewer-Id": "B" }],
    ["?viewerId=A&viewerId=B", {}],
    ["?viewerId=A&connectionId=A&connectionId=B", {}],
    ["?viewerId=", {}],
    ["", { "X-Drive-Coding-Viewer-Id": "" }],
    ["", { "X-Drive-Coding-Viewer-Id": "A, A" }],
    ["?viewerId=%20A", {}],
    ["?viewerId=A%00", {}],
    ["?viewerId=A%0A", {}],
    ["?viewerId=%E2%82%AC", {}],
  ] as const)(
    "rejects ambiguous or unserializable input %s %j before touch",
    async (query, headers) => {
      const { request, touch } = setup()
      expect((await request(query, headers)).status).toBe(400)
      expect(touch).not.toHaveBeenCalled()
    },
  )

  it("preserves an empty first legacy query as no ID", async () => {
    const { request, touch } = setup()
    expect((await request("?connectionId=&connectionId=A")).status).toBe(200)
    expect(touch).not.toHaveBeenCalled()
  })
})

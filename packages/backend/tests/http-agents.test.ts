import { beforeEach, describe, expect, it, vi } from "vitest"

const { mockLogInfo } = vi.hoisted(() => ({
  mockLogInfo: vi.fn(),
}))

vi.mock("@drive-coding/core/log", () => ({
  createLogger: () => ({ info: mockLogInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}))

import { Hono } from "hono"
import { AGENT_ID_HEADER } from "../src/agent-identity.js"
import { createInMemoryAgentRegistry } from "../src/agents/registry"
import type { AgentOrchestrator, CreateAndSpawnResult } from "../src/app/agent-orchestrator"
import { closeAllAgents } from "../src/app/close-all-agents.js"
import { registerAgentEventsHttp } from "../src/delivery/agent-events-http.js"
import { wrapOrchestratorWithAgentEvents } from "../src/delivery/agent-events-orchestrator.js"
import { registerAgentsHttp } from "../src/delivery/http-agents"
// slice liveness C2: ה-http-cache הוא module-level — מנקים בין טסטים כדי שלא ידלוף.
import { httpCacheInvalidateAll } from "../src/delivery/http-cache"
import { CF_ACCESS_EMAIL_HEADER } from "../src/delivery/opened-by-email.js"
import type { SessionHistoryStore } from "../src/history/session-history-store.js"
import { checkNotifyOnDoneScope } from "../src/scope-write.js"
import { createAgentEventBus } from "../src/session-host/agent-events.js"
import type { AgentSessionRegistry } from "../src/session-host/registry.js"

beforeEach(() => {
  httpCacheInvalidateAll()
  mockLogInfo.mockClear()
})

// עזר-בדיקה: זיוף sessionHistoryStore עם ריגול — עדיף על דיסק אמיתי (D7).
function makeFakeSessionHistoryStore(): SessionHistoryStore {
  return {
    recordAttach: vi.fn(),
    hideFolder: vi.fn(() => Promise.resolve()),
    listProjects: vi.fn(() => []),
    listCliSessionRows: vi.fn(() => []),
    listUsageRecords: vi.fn(() => []),
    ingestUsageUpdate: vi.fn(),
    onTurnEnded: vi.fn(),
    findSession: vi.fn(() => null),
    close: vi.fn(),
  } as unknown as SessionHistoryStore
}

function makeApp(opts?: {
  sessionHistoryStore?: ReturnType<typeof makeFakeSessionHistoryStore>
  sidecar?: string
  eventBus?: ReturnType<typeof createAgentEventBus>
  checkSubscriberScope?: boolean
}) {
  const app = new Hono()
  const registry = createInMemoryAgentRegistry()

  /**
   * Mock orchestrator — Slice 10 API.
   * createAndSpawn now returns CreateAndSpawnResult (not Agent).
   */
  const orchestrator: AgentOrchestrator = {
    async createAndSpawn(input): Promise<CreateAndSpawnResult> {
      const agent = await registry.create(input)
      await registry.update(agent.id, { status: "ready", bridgePort: 7100 })
      return {
        agentId: agent.id,
        cwd: agent.cwd,
        cliKind: agent.cliKind,
        wsUrl: `ws://127.0.0.1:7100/`,
        bridgePort: 7100,
        status: "spawning",
      }
    },
    async deleteAndKill(id) {
      await registry.delete(id).catch(() => {})
    },
    // Delegates to the real implementation so the route test exercises the
    // actual bulk semantics, not a stub that always succeeds.
    deleteAllAndKill() {
      return closeAllAgents(
        () => registry.list(),
        (id) => this.deleteAndKill(id),
      )
    },
    getBridgePort: vi.fn(() => 7100),
  }

  const sessionHistoryStore = opts?.sessionHistoryStore ?? makeFakeSessionHistoryStore()
  const agentSessionRegistry = { getHost: vi.fn() } as unknown as AgentSessionRegistry
  registerAgentsHttp(app, {
    registry,
    orchestrator: opts?.eventBus
      ? wrapOrchestratorWithAgentEvents(orchestrator, opts.eventBus)
      : orchestrator,
    sessionHistoryStore,
    ...(opts?.checkSubscriberScope
      ? {
          checkNotifyOnDone: (token, subscriberId) =>
            checkNotifyOnDoneScope(token, subscriberId, {
              registry,
              sessionRegistry: agentSessionRegistry,
            }),
        }
      : {}),
    env: { ...process.env, AGENT_SIDECAR: opts?.sidecar },
  })
  if (opts?.eventBus) {
    registerAgentEventsHttp(app, {
      registry,
      eventBus: opts.eventBus,
      agentSessionRegistry,
    })
  }
  return { app, registry, orchestrator, sessionHistoryStore }
}

function jsonRequest(app: Hono, path: string, method: string, body: unknown) {
  return app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

describe("HTTP /api/agents", () => {
  it.each([
    ["GET", "", undefined],
    ["PATCH", "", { agentNotes: "updated" }],
    ["DELETE", "", undefined],
    ["POST", "/subscribe", {}],
  ])("adds the missing record code to %s %s", async (method, suffix, body) => {
    const eventBus = createAgentEventBus()
    const { app, registry, orchestrator } = makeApp({ eventBus })
    const update = vi.spyOn(registry, "update")
    const remove = vi.spyOn(orchestrator, "deleteAndKill")
    const subscribe = vi.spyOn(eventBus, "subscribe")
    const response = await jsonRequest(app, `/api/agents/missing${suffix}`, method, body)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: "agent not found", code: "agent_not_found" })
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })
  describe("GET /api/agents", () => {
    it("returns empty list", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents")
      expect(res.status).toBe(200)
      // slice liveness C2: no-store נקודתי על GET /api/agents.
      expect(res.headers.get("Cache-Control")).toBe("no-store")
      const body = await res.json()
      expect(body).toEqual({ agents: [] })
    })

    it("returns created agents", async () => {
      const { app, registry } = makeApp()
      await registry.create({ cliKind: "opencode", cwd: "/x" })
      const res = await app.request("/api/agents")
      const body = await res.json()
      expect(body.agents).toHaveLength(1)
    })

    it("strips bridgePort but exposes acpSessionId (Slice 10)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { bridgePort: 7100, acpSessionId: "sess_abc" })
      const res = await app.request("/api/agents")
      const body = await res.json()
      expect(body.agents[0]).not.toHaveProperty("bridgePort")
      // Slice 10: acpSessionId is exposed — FE needs it on reload for loadSession()
      expect(body.agents[0].acpSessionId).toBe("sess_abc")
    })
  })

  describe("POST /api/agents", () => {
    it.each(["legacy", "canonical", "both"] as const)(
      "normalizes %s subscribe input once",
      async (form) => {
        const eventBus = createAgentEventBus()
        const { app, registry, orchestrator } = makeApp({ eventBus, checkSubscriberScope: true })
        const parent = await registry.create({ cliKind: "opencode", cwd: "/parent" })
        const create = vi.spyOn(orchestrator, "createAndSpawn")
        const subscribe = vi.spyOn(eventBus, "subscribe")
        const response = await app.request("/api/agents", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            [CF_ACCESS_EMAIL_HEADER]: "test@example.com",
          },
          body: JSON.stringify({
            cliKind: "opencode",
            cwd: "/child",
            parentAgentId: parent.id,
            includeLastAssistantText: true,
            ...(form !== "canonical" && { notifyOnDone: parent.id }),
            ...(form !== "legacy" && { subscribeOnOpenAgentId: parent.id }),
          }),
        })
        const result = (await response.json()) as CreateAndSpawnResult
        expect(response.status).toBe(201)
        expect(result).toEqual({
          agentId: expect.any(String),
          cwd: "/child",
          cliKind: "opencode",
          wsUrl: "ws://127.0.0.1:7100/",
          bridgePort: 7100,
          status: "spawning",
        })
        expect(create).toHaveBeenCalledExactlyOnceWith({
          cliKind: "opencode",
          cwd: "/child",
          parentAgentId: parent.id,
          openedByEmail: "test@example.com",
          notifyOnDone: parent.id,
          includeLastAssistantText: true,
        })
        expect(subscribe).toHaveBeenCalledExactlyOnceWith(result.agentId, parent.id, {
          includeLastAssistantText: true,
        })
      },
    )

    it.each([
      [
        "00000000-0000-4000-8000-000000000001",
        "00000000-0000-4000-8000-000000000002",
        /must match/,
      ],
      ["invalid", "invalid", /uuid/i],
      ["00000000-0000-4000-8000-000000000001", "invalid", /subscribeOnOpenAgentId/],
      ["invalid", "00000000-0000-4000-8000-000000000001", /notifyOnDone/],
    ])(
      "rejects subscription pair (%s, %s) before create or subscribe",
      async (notifyOnDone, subscribeOnOpenAgentId, error) => {
        const eventBus = createAgentEventBus()
        const { app, registry, orchestrator } = makeApp({ eventBus })
        const create = vi.spyOn(orchestrator, "createAndSpawn")
        const subscribe = vi.spyOn(eventBus, "subscribe")
        const res = await jsonRequest(app, "/api/agents", "POST", {
          cliKind: "opencode",
          cwd: "/child",
          notifyOnDone,
          subscribeOnOpenAgentId,
        })
        expect(res.status).toBe(400)
        expect(((await res.json()) as { error: string }).error).toMatch(error)
        expect(create).not.toHaveBeenCalled()
        expect(subscribe).not.toHaveBeenCalled()
        expect(await registry.list()).toEqual([])
      },
    )
    it.each([
      { name: "parent field only", hasParent: true, hasHeader: false, env: undefined },
      { name: "independent env", hasParent: true, hasHeader: false, env: { DC_PARENT: "legacy" } },
      { name: "legacy env only", hasParent: false, hasHeader: false, env: { DC_PARENT: "legacy" } },
      { name: "identity header only", hasParent: false, hasHeader: true, env: undefined },
    ])("uses the body parent field for $name", async ({ hasParent, hasHeader, env }) => {
      const { app, registry, orchestrator } = makeApp()
      const parent = await registry.create({ cliKind: "cursor", cwd: "/tmp/parent" })
      const create = vi.spyOn(orchestrator, "createAndSpawn")
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(hasHeader ? { [AGENT_ID_HEADER]: parent.id } : {}),
        },
        body: JSON.stringify({
          cliKind: "cursor",
          cwd: "/tmp/child",
          ...(hasParent ? { parentAgentId: parent.id } : {}),
          env,
        }),
      })

      expect(res.status).toBe(201)
      expect(create).toHaveBeenCalledOnce()
      expect(create.mock.calls[0]?.[0].env).toEqual(env)
      const { agentId } = (await res.json()) as CreateAndSpawnResult
      const read = await app.request(`/api/agents/${agentId}`)
      expect(read.status).toBe(200)
      const { agent } = await read.json()
      expect(agent.id).toBe(agentId)
      expect(agent.parentAgentId).toBe(hasParent ? parent.id : undefined)
    })

    it.each([
      ["sidecar at the boundary", "cursor", "cursor", 46_066, 201],
      ["sidecar over the boundary", "cursor", "cursor", 46_067, 400],
      ["ordinary spawn", "cursor", "", 46_067, 201],
      ["in-process", "codex", "cursor", 46_067, 201],
    ])("applies the encoded env limit to %s", async (_name, cliKind, sidecar, length, status) => {
      const { app, registry } = makeApp({ sidecar })
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind, cwd: "/tmp", env: { PADDING: "x".repeat(length) } }),
      })
      expect(res.status).toBe(status)
      const rows = await registry.list()
      if (status === 400) {
        expect(await res.json()).toEqual({ error: "agent env too large: 61444 > 61440 (encoded)" })
        expect(rows).toEqual([])
      } else {
        expect(rows).toHaveLength(1)
      }
    })

    it("creates with valid input — returns CreateAndSpawnResult", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "opencode", cwd: "/foo" }),
      })
      expect(res.status).toBe(201)
      const body = await res.json()
      // Slice 10: response is CreateAndSpawnResult, not { agent: AgentPublic }
      expect(body.agentId).toBeTruthy()
      expect(body.cliKind).toBe("opencode")
      expect(body.status).toBe("spawning")
      expect(typeof body.bridgePort).toBe("number")
    })

    it("creates agent and returns wsUrl + bridgePort", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "opencode", cwd: "/tmp" }),
      })
      expect(res.status).toBe(201)
      const body = await res.json()
      expect(body.wsUrl).toBeTruthy()
      expect(body.bridgePort).toBe(7100)
    })

    it("rejects empty cwd", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "opencode", cwd: "" }),
      })
      expect(res.status).toBe(400)
    })

    it("rejects invalid json", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      })
      expect(res.status).toBe(400)
    })

    it("rejects unknown cliKind (open-cli-registry: not in the effective registry, not a schema failure)", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "vim", cwd: "/foo" }),
      })
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body).toHaveProperty("known")
      expect(Array.isArray(body.known)).toBe(true)
    })

    it("creates with modelOverride", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "claude", cwd: "/x", modelOverride: "claude-sonnet-4" }),
      })
      expect(res.status).toBe(201)
      const body = await res.json()
      expect(body.cwd).toBe("/x")
    })

    // slice project-system-prompt Commit 1 — systemPrompt accepted by CreateAgentInputFull
    // and forwarded to orchestrator.createAndSpawn.
    it("creates with systemPrompt — accepted by schema and forwarded to orchestrator", async () => {
      let received: unknown
      const app = new Hono()
      const registry = createInMemoryAgentRegistry()
      const orchestrator: AgentOrchestrator = {
        async createAndSpawn(input): Promise<CreateAndSpawnResult> {
          received = input
          const agent = await registry.create(input)
          await registry.update(agent.id, { status: "ready", bridgePort: 7100 })
          return {
            agentId: agent.id,
            cwd: agent.cwd,
            cliKind: agent.cliKind,
            wsUrl: `ws://127.0.0.1:7100/`,
            bridgePort: 7100,
            status: "spawning",
          }
        },
        async deleteAndKill(id) {
          await registry.delete(id).catch(() => {})
        },
        getBridgePort: vi.fn(() => 7100),
      }
      registerAgentsHttp(app, {
        registry,
        orchestrator,
        sessionHistoryStore: makeFakeSessionHistoryStore(),
        env: process.env,
      })

      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cliKind: "claude",
          cwd: "/x",
          systemPrompt: "Always end every reply with QAZ",
        }),
      })
      expect(res.status).toBe(201)
      expect((received as { systemPrompt?: string | null })?.systemPrompt).toBe(
        "Always end every reply with QAZ",
      )
    })

    it("creates without systemPrompt — omitted (not required)", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "claude", cwd: "/x" }),
      })
      expect(res.status).toBe(201)
    })

    // slice session-create-contract C1 — permissionPolicy accepted + forwarded; absence unchanged.
    it("creates with permissionPolicy — accepted by schema and forwarded to orchestrator", async () => {
      let received: unknown
      const app = new Hono()
      const registry = createInMemoryAgentRegistry()
      const orchestrator: AgentOrchestrator = {
        async createAndSpawn(input): Promise<CreateAndSpawnResult> {
          received = input
          const agent = await registry.create(input)
          await registry.update(agent.id, { status: "ready", bridgePort: 7100 })
          return {
            agentId: agent.id,
            cwd: agent.cwd,
            cliKind: agent.cliKind,
            wsUrl: `ws://127.0.0.1:7100/`,
            bridgePort: 7100,
            status: "spawning",
          }
        },
        async deleteAndKill(id) {
          await registry.delete(id).catch(() => {})
        },
        getBridgePort: vi.fn(() => 7100),
      }
      registerAgentsHttp(app, {
        registry,
        orchestrator,
        sessionHistoryStore: makeFakeSessionHistoryStore(),
        env: process.env,
      })

      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cliKind: "claude",
          cwd: "/x",
          permissionPolicy: "allow_once",
        }),
      })
      expect(res.status).toBe(201)
      expect((received as { permissionPolicy?: string })?.permissionPolicy).toBe("allow_once")
    })

    it("POST without permissionPolicy — same as before (regression)", async () => {
      let received: unknown
      const app = new Hono()
      const registry = createInMemoryAgentRegistry()
      const orchestrator: AgentOrchestrator = {
        async createAndSpawn(input): Promise<CreateAndSpawnResult> {
          received = input
          const agent = await registry.create(input)
          await registry.update(agent.id, { status: "ready", bridgePort: 7100 })
          return {
            agentId: agent.id,
            cwd: agent.cwd,
            cliKind: agent.cliKind,
            wsUrl: `ws://127.0.0.1:7100/`,
            bridgePort: 7100,
            status: "spawning",
          }
        },
        async deleteAndKill(id) {
          await registry.delete(id).catch(() => {})
        },
        getBridgePort: vi.fn(() => 7100),
      }
      registerAgentsHttp(app, {
        registry,
        orchestrator,
        sessionHistoryStore: makeFakeSessionHistoryStore(),
        env: process.env,
      })

      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "claude", cwd: "/x" }),
      })
      expect(res.status).toBe(201)
      expect(received).toEqual(expect.objectContaining({ cliKind: "claude", cwd: "/x" }))
      expect(received).not.toHaveProperty("permissionPolicy")
    })

    it("returns 500 if orchestrator throws", async () => {
      const app = new Hono()
      const registry = createInMemoryAgentRegistry()
      const failingOrchestrator: AgentOrchestrator = {
        async createAndSpawn() {
          throw new Error("bridge spawn failed")
        },
        async deleteAndKill() {},
        getBridgePort: vi.fn(() => null),
      }
      registerAgentsHttp(app, {
        registry,
        orchestrator: failingOrchestrator,
        sessionHistoryStore: makeFakeSessionHistoryStore(),
        env: process.env,
      })

      const res = await app.request("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cliKind: "opencode", cwd: "/tmp" }),
      })
      expect(res.status).toBe(500)
      const body = await res.json()
      expect(body.error).toContain("bridge spawn failed")
    })

    // slice session-attribution-core C1 — fail-open header attribution (AGENTS.md silent-branch pin)
    describe("openedByEmail from CF Access header", () => {
      async function postAndList(
        app: ReturnType<typeof makeApp>["app"],
        opts: { headers?: Record<string, string>; body?: Record<string, unknown> } = {},
      ) {
        const res = await app.request("/api/agents", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...opts.headers,
          },
          body: JSON.stringify(opts.body ?? { cliKind: "opencode", cwd: "/tmp/attr" }),
        })
        expect(res.status).toBe(201)
        const listRes = await app.request("/api/agents")
        return listRes.json() as Promise<{ agents: Array<{ openedByEmail?: string }> }>
      }

      it("no header — GET omits openedByEmail and logs none", async () => {
        const { app } = makeApp()
        const body = await postAndList(app)
        expect(body.agents[0]).not.toHaveProperty("openedByEmail")
        expect(mockLogInfo).toHaveBeenCalledWith(
          { accessEmailHeader: "none" },
          "openedByEmail attribution",
        )
      })

      it("empty or whitespace header — same as no header", async () => {
        const { app } = makeApp()
        for (const value of ["", "   "]) {
          mockLogInfo.mockClear()
          const body = await postAndList(app, {
            headers: { [CF_ACCESS_EMAIL_HEADER]: value },
          })
          expect(body.agents.at(-1)).not.toHaveProperty("openedByEmail")
          expect(mockLogInfo).toHaveBeenCalledWith(
            { accessEmailHeader: "none" },
            "openedByEmail attribution",
          )
        }
      })

      it("header present — stores email on agent", async () => {
        const { app } = makeApp()
        const body = await postAndList(app, {
          headers: { [CF_ACCESS_EMAIL_HEADER]: "test@x.com" },
        })
        expect(body.agents[0]?.openedByEmail).toBe("test@x.com")
        expect(mockLogInfo).toHaveBeenCalledWith(
          { accessEmailHeader: CF_ACCESS_EMAIL_HEADER },
          "openedByEmail attribution",
        )
      })

      it("body openedByEmail without header — ignored (not from body)", async () => {
        const { app } = makeApp()
        const body = await postAndList(app, {
          body: { cliKind: "opencode", cwd: "/tmp/evil", openedByEmail: "evil@x.com" },
        })
        expect(body.agents[0]).not.toHaveProperty("openedByEmail")
        expect(mockLogInfo).toHaveBeenCalledWith(
          { accessEmailHeader: "none" },
          "openedByEmail attribution",
        )
      })

      it("body openedByEmail with real header — value from header, not body", async () => {
        const { app } = makeApp()
        const body = await postAndList(app, {
          headers: { [CF_ACCESS_EMAIL_HEADER]: "real@x.com" },
          body: { cliKind: "opencode", cwd: "/tmp/both", openedByEmail: "evil@x.com" },
        })
        expect(body.agents[0]?.openedByEmail).toBe("real@x.com")
      })
    })
  })

  describe("GET /api/agents/:id", () => {
    it("returns existing agent", async () => {
      const { app, registry } = makeApp()
      const created = await registry.create({ cliKind: "opencode", cwd: "/x" })
      const res = await app.request(`/api/agents/${created.id}`)
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.agent.id).toBe(created.id)
    })

    it("404 for unknown", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents/unknown")
      expect(res.status).toBe(404)
    })
  })

  describe("DELETE /api/agents/:id", () => {
    it("deletes existing", async () => {
      const { app, registry } = makeApp()
      const created = await registry.create({ cliKind: "opencode", cwd: "/x" })
      const res = await app.request(`/api/agents/${created.id}`, { method: "DELETE" })
      expect(res.status).toBe(204)
      expect(await registry.get(created.id)).toBeNull()
    })

    it("404 for unknown", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents/unknown", { method: "DELETE" })
      expect(res.status).toBe(404)
    })
  })

  // slice agent-patch-unify C1: שני handlers ישנים (POST session-attached,
  // POST persistent) בוטלו — הסמנטיקה שלהם הוגרה לכאן, ל-PATCH /api/agents/:id
  // הגנרי. שינוי-מעטפת: sessionId → acpSessionId (השם שכבר קיים ב-Agent).
  describe("PATCH /api/agents/:id — attach (migrated from POST session-attached)", () => {
    it("marks agent ready and returns { ok: true }", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { status: "starting" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "sess-abc123", status: "ready" }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toEqual({ ok: true })

      const updated = await registry.get(agent.id)
      expect(updated?.status).toBe("ready")
      expect(updated?.acpSessionId).toBe("sess-abc123")
    })

    it("404 for unknown agent", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents/ghost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "s1", status: "ready" }),
      })
      expect(res.status).toBe(404)
    })

    // הטסט הישן "400 if sessionId missing" (גוף {}) אינו מהגר 1:1: תחת המודל
    // המאוחד sessionId (=acpSessionId) אינו נדרש לבדו — {} הוא no-op חוקי
    // (כמו "omitted title" למטה). הכוונה המקורית — "נסיון-attach בלי מזהה"
    // — מכוסה ע"י טסטי D2 (status-alone / cwd-alone) בהמשך הקובץ.

    // 🔴 D3 — הטסט הקריטי: {acpSessionId} *בלי* status על agent ready עם
    // סשן אחר → 409. השומר קורא agent.status/agent.acpSessionId, לא
    // parsed.status/parsed.acpSessionId. קריאה הפוכה (parsed.status) הייתה
    // מאפשרת PATCH {acpSessionId:"hijack"} לבדו (חוקי תחת D2) לדרוס בשקט.
    it("🔴 409: acpSessionId alone (no status) on ready agent with different session — D3 reads agent.*, not parsed.*", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { status: "ready", acpSessionId: "existing-session" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "different-session" }), // בכוונה בלי status
      })
      expect(res.status).toBe(409)

      // הרישום נשאר ללא שינוי — השומר חסם לפני שהעדכון נגע ברישום
      const unchanged = await registry.get(agent.id)
      expect(unchanged?.acpSessionId).toBe("existing-session")
    })

    it("idempotent: same acpSessionId (no status) on ready agent → 200", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { status: "ready", acpSessionId: "same-session" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "same-session" }),
      })
      expect(res.status).toBe(200)
    })

    it("200 with replace:true: warm switch overwrites acpSessionId despite guard", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { status: "ready", acpSessionId: "session-A" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "session-B", replace: true }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toEqual({ ok: true })

      const updated = await registry.get(agent.id)
      expect(updated?.acpSessionId).toBe("session-B")
      expect(updated?.status).toBe("ready")
    })
  })

  // slice agent-patch-unify C1: הסמנטיקה של POST persistent הוגרה ל-PATCH.
  // "missing field → 400" ו-"unknown agent → 404" הישנים מתלכדים עם טסטים
  // גנריים קיימים ("omitted title (empty body) → no-op", "404 for unknown
  // agent" למעלה) — לא כפולים במכוון.
  describe("PATCH /api/agents/:id — persistent (migrated from POST persistent)", () => {
    it("sets persistent: true → 200 { ok: true } and updates registry", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persistent: true }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toEqual({ ok: true })

      const updated = await registry.get(agent.id)
      expect(updated?.persistent).toBe(true)
    })

    it("sets persistent: false → 200 { ok: true } and updates registry", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { persistent: true })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persistent: false }),
      })
      expect(res.status).toBe(200)
      const updated = await registry.get(agent.id)
      expect(updated?.persistent).toBe(false)
    })

    it("non-boolean body → 400", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persistent: "yes" }),
      })
      expect(res.status).toBe(400)
    })
  })

  // slice session-title-in-process-list: PATCH /api/agents/:id (generic, whitelist: title)
  describe("PATCH /api/agents/:id", () => {
    it.each([
      [{ userNotes: "updated" }, "updated"],
      [{ agentNotes: "updated" }, "updated"],
      [{ userNotes: "", agentNotes: "" }, ""],
      [{ agentNotes: "" }, ""],
      [{}, undefined],
    ] as const)("normalizes note input %j into one stored value", async (json, value) => {
      const { app, registry } = makeApp()
      const { id } = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(id, { userNotes: "prior", sessionFields: {} })
      const update = vi.spyOn(registry, "update")
      const path = `/api/agents/${id}`
      const res = await jsonRequest(app, path, "PATCH", json)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
      if (value === undefined) {
        expect(update).not.toHaveBeenCalled()
      } else {
        expect(update).toHaveBeenCalledExactlyOnceWith(id, { userNotes: value })
      }
      const { agent } = (await (await app.request(path)).json()) as { agent: unknown }
      expect(agent).toMatchObject({
        id,
        userNotes: value ?? "prior",
        agentNotes: value ?? "prior",
        sessionFields: {},
        agentFields: {},
      })
      expect(await registry.get(id)).not.toHaveProperty("agentNotes")
    })

    it.each([
      { userNotes: "prior", agentNotes: "" },
      { userNotes: "prior", agentNotes: null },
      { agentNotes: "updated", agentFields: {} },
    ])("rejects %j before update or history attach", async (notes) => {
      const { app, registry, sessionHistoryStore } = makeApp()
      const { id } = await registry.create({ cliKind: "opencode", cwd: "/x" })
      const update = vi.spyOn(registry, "update")
      const res = await jsonRequest(app, `/api/agents/${id}`, "PATCH", {
        ...notes,
        acpSessionId: "other",
        title: "changed",
      })
      expect(res.status).toBe(400)
      expect(update).not.toHaveBeenCalled()
      expect(sessionHistoryStore.recordAttach).not.toHaveBeenCalled()
    })

    it("preserves stored metadata on ACP replacement and keeps list aliases consistent through TTL", async () => {
      const { app, registry, sessionHistoryStore } = makeApp()
      const { id } = await registry.create({ cliKind: "opencode", cwd: "/x" })
      const path = `/api/agents/${id}`
      const before = (await (await app.request(path)).json()) as { agent: unknown }
      for (const key of ["agentNotes", "userNotes", "agentFields", "sessionFields"]) {
        expect(before.agent).not.toHaveProperty(key)
      }
      const fields = { project: "fixture" }
      await registry.update(id, {
        userNotes: "prior",
        sessionFields: fields,
        status: "ready",
        acpSessionId: "old",
      })
      const now = vi.spyOn(Date, "now")
      const start = Date.now()
      now.mockReturnValue(start)
      try {
        const first = await app.request("/api/agents")
        const cached = (await first.json()) as { agents: unknown[] }
        expect(first.headers.get("Cache-Control")).toBe("no-store")
        expect(cached.agents[0]).toMatchObject({
          id,
          userNotes: "prior",
          agentNotes: "prior",
          sessionFields: fields,
          agentFields: fields,
        })

        const update = vi.spyOn(registry, "update")
        const rejected = await jsonRequest(app, path, "PATCH", { acpSessionId: "new" })
        expect(rejected.status).toBe(409)
        expect(update).not.toHaveBeenCalled()
        expect(sessionHistoryStore.recordAttach).not.toHaveBeenCalled()

        const replaced = await jsonRequest(app, path, "PATCH", {
          replace: true,
          acpSessionId: "new",
        })
        expect(replaced.status).toBe(200)
        expect(update).toHaveBeenCalledExactlyOnceWith(id, { acpSessionId: "new" })
        expect(sessionHistoryStore.recordAttach).toHaveBeenCalledOnce()
        const { agent } = (await (await app.request(path)).json()) as { agent: unknown }
        expect(agent).toMatchObject({
          id,
          acpSessionId: "new",
          userNotes: "prior",
          agentNotes: "prior",
          sessionFields: fields,
          agentFields: fields,
        })
        const written = await jsonRequest(app, path, "PATCH", { agentNotes: "" })
        expect(written.status).toBe(200)
        now.mockReturnValue(start + 1500)
        const hit = await app.request("/api/agents")
        expect(hit.headers.get("Cache-Control")).toBe("no-store")
        expect(await hit.json()).toEqual(cached)
        now.mockReturnValue(start + 1501)
        const fresh = await app.request("/api/agents")
        expect(fresh.headers.get("Cache-Control")).toBe("no-store")
        expect(((await fresh.json()) as { agents: unknown[] }).agents[0]).toMatchObject({
          id,
          acpSessionId: "new",
          userNotes: "",
          agentNotes: "",
          sessionFields: fields,
          agentFields: fields,
        })
      } finally {
        now.mockRestore()
      }
    })
    it("sets titleManual + title → GET reflects both (slice session-title-manual C0)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titleManual: true, title: "manual x" }),
      })
      expect(res.status).toBe(200)

      const listRes = await app.request("/api/agents")
      const listBody = await listRes.json()
      const found = listBody.agents.find((a: { id: string }) => a.id === agent.id)
      expect(found.titleManual).toBe(true)
      expect(found.title).toBe("manual x")
    })

    it("sets title → 200 {ok}, and GET /api/agents reflects it", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "מה זה TypeScript" }),
      })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toEqual({ ok: true })

      const listRes = await app.request("/api/agents")
      const listBody = await listRes.json()
      const found = listBody.agents.find((a: { id: string }) => a.id === agent.id)
      expect(found.title).toBe("מה זה TypeScript")
    })

    // 🟢 D1 — status עכשיו מוצהר בסכימה, אבל מצומצם לליטרל "ready". הטסט הזה
    // שורד כלשונו: "crashed" נדחה (400). שים לב: גוף הבקשה הזה חסר acpSessionId,
    // ולכן D2 (צימוד) *גם הוא* היה מחזיר 400 בפני עצמו — הטסט הזה מוגן בשתי
    // שכבות בו-זמנית ולכן **אינו** מבחין לבדו בין M1 (D1) ל-M2 (D2). הבחנה
    // מבודדת ל-D1 ר' בטסט הבא, שמראה acpSessionId (חוסם את D2) + status:"crashed".
    it("rejects status:'crashed' — whitelist + D1 both reject (belt and suspenders)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { status: "ready" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "hi", status: "crashed" }),
      })
      expect(res.status).toBe(400)

      // status must remain unchanged — whitelist blocked the whole request
      const unchanged = await registry.get(agent.id)
      expect(unchanged?.status).toBe("ready")
      expect(unchanged?.title).toBeUndefined()
    })

    // 🔴 D1 מבודד מ-D2 — נמדד: גוף עם title+status בלבד (הטסט הקודם) נחסם גם
    // ע"י D2 (חסר acpSessionId), ולכן M1 (הסרת הליטרל) אינו מפיל אותו. הטסט
    // הזה, בדיוק כמו שורת status-bad בפרוב, מוסיף acpSessionId כדי לחסום את
    // D2 ולבודד את D1 — זה הטסט ש-M1 באמת מפיל ברמת ה-unit (לא רק בפרוב).
    it("🔴 rejects status:'crashed' with acpSessionId present — D1 isolated from D2 (matches probe row status-bad)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "s1", status: "crashed" }),
      })
      expect(res.status).toBe(400)
    })

    it("404 for unknown agent", async () => {
      const { app } = makeApp()
      const res = await app.request("/api/agents/ghost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "hi" }),
      })
      expect(res.status).toBe(404)
    })

    it("invalid json → 400", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      })
      expect(res.status).toBe(400)
    })

    it("title: null clears the title", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { title: "old title" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: null }),
      })
      expect(res.status).toBe(200)
      const updated = await registry.get(agent.id)
      expect(updated?.title).toBeNull()
    })

    it("omitted title (empty body) → no-op, existing title preserved", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { title: "keep me" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(200)
      const updated = await registry.get(agent.id)
      expect(updated?.title).toBe("keep me")
    })

    it("sets userNotes → GET reflects it (slice session-memory C0)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userNotes: "session note" }),
      })
      expect(res.status).toBe(200)

      const listRes = await app.request("/api/agents")
      const listBody = await listRes.json()
      const found = listBody.agents.find((a: { id: string }) => a.id === agent.id)
      expect(found.userNotes).toBe("session note")
    })

    it("rejects PATCH sessionFields → 400 (slice session-memory C0)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionFields: { a: "1" } }),
      })
      expect(res.status).toBe(400)
    })

    // מחלקה 3 — "לעולם-לא-מ-HTTP": onUndeclaredKey("reject") נדחית גם אחרי
    // הצטרפות השדות האופציונליים החדשים. (M6 מסירה את השכבה הזו.)
    it.each([
      ["bridgePort", { bridgePort: 9999 }],
      ["crashReason", { crashReason: "x" }],
      ["id", { id: "other" }],
    ])("rejects undeclared field %s → 400 (class-3 whitelist)", async (_label, extra) => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(extra),
      })
      expect(res.status).toBe(400)
    })

    // D2 — צימוד: status/cwd בלי acpSessionId → 400. הבדיקה חייבת לרוץ *לפני*
    // registry.get — אחרת agent לא-קיים יחזיר 404 במקום 400 (§3.5 סדר-הבדיקות).
    it("status alone (no acpSessionId) → 400 (D2 coupling)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ready" }),
      })
      expect(res.status).toBe(400)
    })

    it("cwd alone (no acpSessionId) → 400 (D2 coupling)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: "/tmp" }),
      })
      expect(res.status).toBe(400)
    })

    // D5 — cwd עובר validateCwd, בדיוק כמו ב-POST /api/agents. נתיב יחסי לא-חוקי.
    it("invalid cwd → 400 (D5 validateCwd)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acpSessionId: "s1", cwd: "relative/not/absolute" }),
      })
      expect(res.status).toBe(400)
    })

    // 🔴 D4 — שכבה (ב) היא extract *ושומר-undefined*. PATCH {title} על agent
    // ready עם acpSessionId+cwd קיימים לא יכול למחוק אותם — registry.update
    // מבצע spread בלי סינון, ולכן { cwd: undefined } היה מוחק בשקט.
    it("🔴 PATCH {title} alone does not erase status/acpSessionId/cwd (D4 undefined-guard)", async () => {
      const { app, registry } = makeApp()
      const agent = await registry.create({ cliKind: "opencode", cwd: "/original" })
      await registry.update(agent.id, {
        status: "ready",
        acpSessionId: "sess-keep",
        cwd: "/original",
      })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "x" }),
      })
      expect(res.status).toBe(200)

      const updated = await registry.get(agent.id)
      expect(updated?.title).toBe("x")
      expect(updated?.status).toBe("ready")
      expect(updated?.acpSessionId).toBe("sess-keep")
      expect(updated?.cwd).toBe("/original")
    })

    // D7 — תופעות-projectsRegistry מותנות בנוכחות acpSessionId (עובדת-חיבור).
    // PATCH {title} בלבד לא אמור לרשום פרויקט או לדרוס lastSessionId.
    it("PATCH {title} alone does not touch sessionHistoryStore (D7 conditional side-effects)", async () => {
      const sessionHistoryStore = makeFakeSessionHistoryStore()
      const { app, registry } = makeApp({ sessionHistoryStore })
      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      await registry.update(agent.id, { status: "ready", acpSessionId: "sess-1" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "x" }),
      })
      expect(res.status).toBe(200)
      expect(sessionHistoryStore.recordAttach).not.toHaveBeenCalled()
    })

    // חלק ב של הפרוב: attach מלא עם cwd → 200, agent.cwd משתנה, ו-sessionHistoryStore
    // רושם תחת ה-cwd *החדש* (לא הישן) — זו שרשרת ה-cwd שכל הסלייס נבנה סביבה.
    it("full attach (acpSessionId+status+cwd) → 200, agent.cwd updated, sessionHistoryStore recorded under new cwd", async () => {
      const sessionHistoryStore = makeFakeSessionHistoryStore()
      const { app, registry } = makeApp({ sessionHistoryStore })
      const agent = await registry.create({ cliKind: "opencode", cwd: "/tmp/probe-dirA" })

      const res = await app.request(`/api/agents/${agent.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          acpSessionId: "sess-from-dirB",
          status: "ready",
          cwd: "/tmp/probe-dirB",
        }),
      })
      expect(res.status).toBe(200)

      const updated = await registry.get(agent.id)
      expect(updated?.cwd).toBe("/tmp/probe-dirB")
      expect(updated?.status).toBe("ready")
      expect(updated?.acpSessionId).toBe("sess-from-dirB")

      expect(sessionHistoryStore.recordAttach).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: "/tmp/probe-dirB",
          acpSessionId: "sess-from-dirB",
          cliKind: "opencode",
        }),
      )
    })
  })

  // slice active-agents: GET /api/agents enriched with pid + attached via bridgeManager mock
  describe("GET /api/agents — runtime enrichment (bridgeManager mock)", () => {
    it("returns pid and attached when bridgeManager provided", async () => {
      const app = new Hono()
      const registry = createInMemoryAgentRegistry()
      const orchestrator: AgentOrchestrator = {
        async createAndSpawn(input): Promise<CreateAndSpawnResult> {
          const agent = await registry.create(input)
          return {
            agentId: agent.id,
            cwd: agent.cwd,
            cliKind: agent.cliKind,
            wsUrl: "ws://127.0.0.1:7100/",
            bridgePort: 7100,
            status: "spawning",
          }
        },
        async deleteAndKill(id) {
          await registry.delete(id).catch(() => {})
        },
        getBridgePort: vi.fn(() => 7100),
      }

      const bridgeManager = {
        getRuntimeInfo: vi.fn((_id: string) => ({
          pid: 12345,
          attached: true,
          busy: false,
          lastMessageAt: null,
          lastSeenAt: null,
          via: "ws" as const,
        })),
        getViewerCount: vi.fn(() => 1),
      }

      registerAgentsHttp(app, {
        registry,
        orchestrator,
        bridgeManager,
        sessionHistoryStore: makeFakeSessionHistoryStore(),
        env: process.env,
      })

      const agent = await registry.create({ cliKind: "opencode", cwd: "/x" })
      const res = await app.request("/api/agents")
      expect(res.status).toBe(200)
      const body = await res.json()
      const agentData = body.agents.find((a: { id: string }) => a.id === agent.id)
      expect(agentData).toBeDefined()
      expect(agentData.pid).toBe(12345)
      expect(agentData.attached).toBe(true)
      expect(agentData.attachedVia).toBe("ws")
      expect(agentData.viewerCount).toBe(1)
      expect(agentData.connectionCount).toBe(1)
      expect(res.headers.get("X-Drive-Coding-Viewer-Api")).toBeNull()
      const cached = await app.request("/api/agents")
      expect(cached.headers.get("X-Drive-Coding-Viewer-Api")).toBeNull()
      expect(await cached.json()).toEqual(body)
      expect(bridgeManager.getViewerCount).toHaveBeenCalledOnce()
    })

    it("includes runtime fields with defaults when bridgeManager not provided", async () => {
      // slice ownership-truth C3: explicit 5-field mapping — bridgeManager absent → defaults.
      // Previously (spread) absent bridgeManager meant no pid/attached keys at all.
      // Now the explicit mapping always includes them with safe defaults.
      const { app, registry } = makeApp()
      await registry.create({ cliKind: "opencode", cwd: "/x" })
      const res = await app.request("/api/agents")
      const body = await res.json()
      expect(body.agents[0].pid).toBeNull()
      expect(body.agents[0].attached).toBe(false)
      expect(body.agents[0].busy).toBe(false)
      expect(body.agents[0].lastMessageAt).toBeNull()
      expect(body.agents[0].attachedVia).toBeUndefined()
    })
  })
})

describe("DELETE /api/agents (bulk)", () => {
  it("🔴 ends every agent and reports them by id", async () => {
    const { app } = makeApp()
    for (const _ of [1, 2, 3]) {
      await app.request("/api/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cliKind: "opencode", cwd: "/tmp" }),
      })
    }

    const res = await app.request("/api/agents", { method: "DELETE" })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { closed: string[]; failed: unknown[] }
    expect(body.closed).toHaveLength(3)
    expect(body.failed).toEqual([])

    const after = (await (await app.request("/api/agents")).json()) as { agents: unknown[] }
    expect(after.agents).toEqual([])
  })

  it("an empty registry answers 200 with nothing closed, not 404", async () => {
    const { app } = makeApp()
    const res = await app.request("/api/agents", { method: "DELETE" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ closed: [], failed: [] })
  })

  it("🔴 the bulk route does not shadow DELETE of a single agent", async () => {
    // Hono matches in order; registering `:id` first would swallow `/api/agents`,
    // and registering the bulk route without care could swallow the specific one.
    const { app } = makeApp()
    const created = (await (
      await app.request("/api/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cliKind: "opencode", cwd: "/tmp" }),
      })
    ).json()) as { agentId: string }

    const one = await app.request(`/api/agents/${created.agentId}`, { method: "DELETE" })
    expect(one.status).toBe(204)
  })
})

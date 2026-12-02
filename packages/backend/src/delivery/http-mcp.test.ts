/**
 * http-mcp.test.ts — integration tests for POST /api/mcp (slice session-bus-mcp C0).
 *
 * Approach: real MCP Client + StreamableHTTPClientTransport against a Hono
 * app via app.request (no listening port). Two sequential Client sessions
 * prove the per-request transport (a singleton throws on the second request).
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createInMemoryAgentRegistry } from "@drive-coding/agent-runtime/client"
import type { AgentRegistry } from "@drive-coding/core"
import { serializeDriveMessage } from "@drive-coding/core/acp/drive-message-envelope"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Hono } from "hono"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as readProcessRssMod from "../adapters/read-process-rss.js"
import { AGENT_ID_HEADER, DRIVE_CODING_AGENT_ID_ENV } from "../agent-identity.js"
import {
  issueToken,
  recordAllowAlwaysGrant,
  recordReplyGrant,
  resetAllowAlwaysGrantsForTests,
  SCOPE_HEADER,
} from "../agent-scope.js"
import type { AgentOrchestrator } from "../app/agent-orchestrator.js"
import { setSelfBaseUrlForTests } from "../instances.js"
import { resetScopePolicyForTests, setScopePolicyOverride } from "../scope-policy.js"
import { createAgentEventBus } from "../session-host/agent-events.js"
import type { AgentSessionRegistry } from "../session-host/registry.js"
import { registerMcpHttp } from "./http-mcp.js"

type HostStub = {
  state: {
    sessionId: string | null
    turnState: string
    modes: unknown
    configOptions: unknown[]
    title: string
    status: string
    lastTurnError: { message: string; at: number } | null
    pending: { permission: null; elicitation: null }
    commands: unknown[]
    messages: Array<{
      id: string
      role: string
      messageId: string | null
      segments: Array<{ id: string; text: string }>
    }>
  }
  prompt: ReturnType<typeof vi.fn>
  cancelActiveTurn: ReturnType<typeof vi.fn>
  setConfigOption: ReturnType<typeof vi.fn>
}

function makeStubSessionRegistry(): AgentSessionRegistry & { hosts: Map<string, HostStub> } {
  const hosts = new Map<string, HostStub>()
  return {
    hosts,
    getHost: vi.fn((id: string) => hosts.get(id)),
    getOrCreateHost: vi.fn(async (id: string) => {
      let host = hosts.get(id)
      if (!host) {
        const created: HostStub = {
          state: {
            sessionId: `sess-${id}`,
            turnState: "idle",
            modes: {
              currentModeId: "ask",
              availableModes: [
                { id: "ask", name: "Ask", description: "Prompt before dangerous operations" },
              ],
            },
            configOptions: [
              {
                id: "model",
                name: "Model",
                description: "Which model to use",
                category: "model",
                type: "select",
                currentValue: "fast",
                options: [{ value: "fast", name: "Fast" }],
              },
            ],
            title: "",
            status: "connected",
            lastTurnError: null,
            pending: { permission: null, elicitation: null },
            commands: [{ name: "huge-commands-blob" }],
            messages: [],
          },
          prompt: vi.fn(),
          cancelActiveTurn: vi.fn(() =>
            created.state.turnState === "idle" ? "no-active-turn" : "cancel-requested",
          ),
          setConfigOption: vi.fn(async () => {}),
        }
        created.prompt = vi.fn(async (_sid: string, content: string) => {
          created.state.messages.push({
            id: `m_${created.state.messages.length + 1}`,
            role: "user",
            messageId: null,
            segments: [{ id: "s_u", text: content }],
          })
          created.state.messages.push({
            id: `m_${created.state.messages.length + 1}`,
            role: "assistant",
            messageId: null,
            segments: [{ id: "s_a", text: `echo:${content}` }],
          })
        })
        hosts.set(id, created)
        host = created
      }
      return { ok: true, entry: { host, broadcaster: {} } }
    }),
    getBroadcaster: vi.fn(() => undefined),
    unregisterHost: vi.fn((id: string) => {
      hosts.delete(id)
    }),
    notifySessionAttached: vi.fn(async () => {}),
    getCwd: vi.fn(() => undefined),
    getCliKind: vi.fn(() => undefined),
    getEpoch: vi.fn(() => 0),
    touchConnection: vi.fn(),
    getRuntimeInfo: vi.fn(() => null),
    getConnectionCount: vi.fn(() => 0),
    stop: vi.fn(),
  } as unknown as AgentSessionRegistry & { hosts: Map<string, HostStub> }
}

function makeOrchestrator(registry: AgentRegistry): AgentOrchestrator {
  return {
    createAndSpawn: vi.fn(async (input) => {
      const agent = await registry.create(input)
      return {
        agentId: agent.id,
        cwd: agent.cwd,
        cliKind: agent.cliKind,
        wsUrl: "",
        bridgePort: 0,
        status: "spawning" as const,
      }
    }),
    deleteAndKill: vi.fn(async (id: string) => {
      await registry.delete(id).catch(() => {})
    }),
    deleteAllAndKill: vi.fn(async () => ({ closed: [], failed: [] })),
    getBridgePort: vi.fn(() => 0),
  }
}

function makeApp(opts?: { mcpHttp?: string; sidecar?: string }) {
  // Hermetic: without this, displayName comes from the machine's ~/.config/drive-coding/cli-specs.jsonc
  // (measured 18/11/2026: a configured machine returned its own display name and failed the test).
  const env: NodeJS.ProcessEnv = {
    CLI_SPECS_FILE: "/nonexistent/drive-coding-test/cli-specs.jsonc",
  }
  env.AGENT_SIDECAR = opts?.sidecar
  if (opts?.mcpHttp !== undefined) env.MCP_HTTP = opts.mcpHttp
  const app = new Hono()
  const registry = createInMemoryAgentRegistry()
  const orchestrator = makeOrchestrator(registry)
  const agentSessionRegistry = makeStubSessionRegistry()
  const eventBus = createAgentEventBus()
  registerMcpHttp(app, {
    registry,
    orchestrator,
    agentSessionRegistry,
    env,
    urlConfig: { port: 4000, host: "127.0.0.1" },
    eventBus,
  })
  return { app, registry, orchestrator, agentSessionRegistry, eventBus }
}

function honoFetch(app: Hono): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init)
    return app.request(req)
  }) as typeof fetch
}

async function connectClient(app: Hono, headers?: Record<string, string>): Promise<Client> {
  const client = new Client({ name: "http-mcp-test", version: "0.0.0" })
  const transport = new StreamableHTTPClientTransport(new URL("http://mcp.test/api/mcp"), {
    fetch: honoFetch(app),
    requestInit: headers ? { headers } : undefined,
  })
  await client.connect(transport)
  return client
}

function toolText(result: unknown): string {
  if (typeof result !== "object" || result === null) return ""
  const content = (result as { content?: Array<{ type?: string; text?: string }> }).content
  const block = content?.find((c) => c.type === "text")
  return block?.text ?? ""
}

function isToolError(result: unknown): boolean {
  return (
    typeof result === "object" && result !== null && "isError" in result && result.isError === true
  )
}

afterEach(() => {
  delete process.env.MCP_HTTP
  setSelfBaseUrlForTests(undefined)
})

describe("POST /api/mcp (slice session-bus-mcp C0)", () => {
  it("is not 404 when MCP_HTTP is unset (default ON)", async () => {
    const { app } = makeApp()
    const res = await app.request("/api/mcp", { method: "POST" })
    expect(res.status).not.toBe(404)
  })

  it("is 404 when MCP_HTTP=0", async () => {
    const { app } = makeApp({ mcpHttp: "0" })
    const res = await app.request("/api/mcp", { method: "POST" })
    expect(res.status).toBe(404)
  })

  it("real MCP client: initialize + tools/list includes session_list", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const version = client.getServerVersion()
    const instructions = client.getInstructions()
    const { tools } = await client.listTools()
    await client.close()
    expect(version?.description).toBeTruthy()
    expect(version?.title).toBeTruthy()
    expect(instructions).toContain("session_open")
    expect(instructions).toContain("configOptions")
    expect(instructions).toContain("session_whoami")
    expect(tools.map((t) => t.name).sort()).toEqual([
      "agent_cancel",
      "agent_unsubscribe",
      "docs_get",
      "session_close",
      "session_field_delete",
      "session_field_set",
      "session_list",
      "session_note_set",
      "session_open",
      "session_send",
      "session_state",
      "session_subscribe",
      "session_surface",
      "session_whoami",
    ])
    expect(instructions).toContain("agent_cancel")
    const cancelTool = tools.find((t) => t.name === "agent_cancel")
    expect(cancelTool?.inputSchema).toMatchObject({
      type: "object",
      required: ["agentId"],
      additionalProperties: false,
      properties: { agentId: { type: "string", minLength: 1 } },
    })
    expect(Object.keys(cancelTool?.inputSchema.properties ?? {})).toEqual(["agentId"])
    expect(instructions).toContain("agent_unsubscribe")
    expect(instructions).not.toContain("session_unsubscribe")
    const unsubscribeTool = tools.find((t) => t.name === "agent_unsubscribe")
    expect(unsubscribeTool?.inputSchema).toMatchObject({
      type: "object",
      required: ["agentId"],
      additionalProperties: false,
      properties: {
        agentId: { type: "string", minLength: 1 },
        subscriberAgentId: { type: "string", minLength: 1 },
      },
    })
    expect(Object.keys(unsubscribeTool?.inputSchema.properties ?? {}).sort()).toEqual([
      "agentId",
      "subscriberAgentId",
    ])
    const openTool = tools.find((t) => t.name === "session_open")
    const schema = openTool?.inputSchema as { properties?: { cli?: { description?: string } } }
    expect(schema?.properties?.cli?.description).toContain("cliKind")
  })

  it("lists guide resource with usage markdown", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const { resources } = await client.listResources()
    await client.close()
    expect(resources.map((r) => r.uri)).toContain("drive-coding://guide")
  })

  it("lists 21 MCP resources including agent docs catalog", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const { resources } = await client.listResources()
    await client.close()
    const uris = resources.map((r) => r.uri)
    expect(resources).toHaveLength(21)
    expect(uris).toContain("drive-coding://docs/index")
    expect(uris).toContain("drive-coding://docs/render-contract")
  })

  it("second Client session succeeds (per-request transport, not singleton)", async () => {
    const { app } = makeApp()
    const first = await connectClient(app)
    const listed1 = await first.listTools()
    await first.close()
    const second = await connectClient(app)
    const listed2 = await second.listTools()
    await second.close()
    expect(listed1.tools.map((t) => t.name)).toContain("session_list")
    expect(listed2.tools.map((t) => t.name)).toContain("session_list")
  })

  it("session_list returns agents from the registry", async () => {
    const { app, registry } = makeApp()
    await registry.create({ cliKind: "cursor", cwd: "/tmp/mcp-c0" })
    const client = await connectClient(app)
    const result = await client.callTool({ name: "session_list", arguments: {} })
    await client.close()
    expect("isError" in result && result.isError).toBeFalsy()
    const body = JSON.parse(toolText(result)) as {
      agents: Array<{ cliKind: string; cwd: string; displayName?: string }>
    }
    expect(body.agents).toHaveLength(1)
    expect(body.agents[0]?.cliKind).toBe("cursor")
    expect(body.agents[0]?.cwd).toBe("/tmp/mcp-c0")
    expect(body.agents[0]?.displayName).toBe("cursor")
  })

  it("session_list exposes roleLabel via toAgentPublic", async () => {
    const { app, registry } = makeApp()
    await registry.create({ cliKind: "cursor", cwd: "/tmp/mcp-role", roleLabel: "executor" })
    const client = await connectClient(app)
    const result = await client.callTool({ name: "session_list", arguments: {} })
    await client.close()
    const body = JSON.parse(toolText(result)) as {
      agents: Array<{ roleLabel?: string }>
    }
    expect(body.agents[0]?.roleLabel).toBe("executor")
  })

  it("source has no self-call via HTTP", () => {
    const src = readFileSync(fileURLToPath(new URL("./http-mcp.ts", import.meta.url)), "utf8")
    expect(src.match(/fetch\(/g) ?? []).toHaveLength(0)
  })
})

describe("session_open rollback after spawn", () => {
  it.each([
    { mode: "host unavailable", cause: "session host did not start: not-found" },
    { mode: "timeout", cause: "session did not come up within 30s" },
    { mode: "host throws", cause: "handshake failed" },
    { mode: "record remains", cause: "handshake failed", status: "Agent close failed" },
    { mode: "close throws", cause: "handshake failed", status: "Agent close failed" },
    { mode: "lookup throws", cause: "handshake failed", status: "Agent close status unknown" },
  ])("keeps the original error and verifies rollback ($mode)", async ({ mode, cause, status }) => {
    const { app, registry, orchestrator, agentSessionRegistry } = makeApp()
    const client = await connectClient(app)
    const close = vi.mocked(orchestrator.deleteAndKill)
    let id = ""
    let now = Date.now()
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now)
    vi.mocked(agentSessionRegistry.getOrCreateHost).mockImplementation(async (agentId) => {
      id = agentId
      if (mode === "host unavailable") return { ok: false, reason: "not-found" }
      if (mode === "timeout") {
        // Advance the polling clock only when the waiter looks up the host.
        vi.mocked(agentSessionRegistry.getHost).mockImplementationOnce(() => {
          now += 31_000
          return undefined
        })
        return { ok: true, entry: {} as never }
      }
      throw new Error(cause)
    })
    if (mode === "record remains") close.mockResolvedValueOnce(undefined)
    if (mode === "close throws") close.mockRejectedValueOnce(new Error("close unavailable"))
    if (mode === "lookup throws") {
      vi.spyOn(registry, "get").mockRejectedValueOnce(new Error("lookup unavailable"))
    }

    try {
      const result = await client.callTool({
        name: "session_open",
        arguments: { cli: "cursor", cwd: process.cwd() },
      })
      expect(isToolError(result)).toBe(true)
      expect(id).not.toBe("")
      expect(close).toHaveBeenCalledExactlyOnceWith(id)
      expect(toolText(result)).toContain(cause)
      expect(toolText(result)).toContain(status ?? "Agent removed")
      expect(toolText(result)).toContain(`agent=${id}`)
      if (!status) {
        expect(toolText(result)).toContain("process termination was not verified")
        expect(await registry.get(id)).toBeNull()
      } else if (mode !== "lookup throws") {
        expect(await registry.get(id)).not.toBeNull()
      }
    } finally {
      clock.mockRestore()
      await client.close()
    }
  })
})

describe("session_open / session_close (slice session-bus-mcp C1)", () => {
  it("session_open maps cli→cliKind, waits for sessionId, returns url", async () => {
    const { app, orchestrator } = makeApp()
    const client = await connectClient(app)
    const result = await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-c1",
        permission: "allow_once",
        publicUrl: "https://example.test",
      },
    })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as {
      agent: string
      sessionId: string
      url: string
      cli?: { kind: string; displayName: string }
      hint?: string
      configOptions?: Array<{ id: string; description?: string }>
    }
    expect(body.agent).toBeTruthy()
    expect(body.sessionId).toBe(`sess-${body.agent}`)
    expect(body.url).toBe(
      `https://example.test/chat/cursor/${body.sessionId}?sessionTransport=http`,
    )
    expect(body.cli).toEqual({ kind: "cursor", displayName: "cursor" })
    expect(body.hint).toContain("configOptions")
    expect(body.hint).toContain("session_close")
    expect(body.configOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "model", description: "Which model to use" }),
      ]),
    )
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({
        cliKind: "cursor",
        cwd: "/tmp/mcp-c1",
        permissionPolicy: "allow_once",
      }),
    )
  })

  it("counts the MCP base and parent against the sidecar env limit before creating an agent", async () => {
    const { app, orchestrator, registry } = makeApp({ sidecar: "cursor" })
    const client = await connectClient(app)
    try {
      const result = await client.callTool({
        name: "session_open",
        arguments: {
          cli: "cursor",
          cwd: "/tmp",
          env: { PADDING: "x".repeat(46_000) },
          base: "http://127.0.0.1:4000",
          parent: "synthetic-parent",
        },
      })
      expect(isToolError(result)).toBe(true)
      expect(toolText(result)).toMatch(/^agent env too large: \d+ > 61440 \(encoded\)$/)
      expect(orchestrator.createAndSpawn).not.toHaveBeenCalled()
      expect(await registry.list()).toEqual([])
    } finally {
      await client.close()
    }
  })

  it("session_open passes env and parent through to createAndSpawn", async () => {
    const { app, orchestrator } = makeApp()
    const client = await connectClient(app)
    await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-c1-env",
        env: { FOO: "bar" },
        parent: "parent-agent",
        publicUrl: "http://127.0.0.1:4055",
      },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          FOO: "bar",
          DC_PARENT: "parent-agent",
          DC_BASE: "http://127.0.0.1:4055",
          DRIVE_CODING_BASE: "http://127.0.0.1:4055",
        }),
        parentAgentId: "parent-agent",
      }),
    )
  })

  it("session_open passes closeOnTurnEnd through to createAndSpawn", async () => {
    const { app, orchestrator } = makeApp()
    const client = await connectClient(app)
    await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-c1-close-flag",
        closeOnTurnEnd: true,
      },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ closeOnTurnEnd: true }),
    )
  })

  it("session_open passes notifyOnDone through to createAndSpawn", async () => {
    const { app, orchestrator } = makeApp()
    const subscriberId = "00000000-0000-4000-8000-000000000099"
    const client = await connectClient(app)
    await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-c1-notify-done",
        notifyOnDone: subscriberId,
      },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ notifyOnDone: subscriberId }),
    )
  })

  it("session_open passes systemPrompt through to createAndSpawn", async () => {
    const { app, orchestrator } = makeApp()
    const client = await connectClient(app)
    await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-charter",
        systemPrompt: "CHARTER_X",
      },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ systemPrompt: "CHARTER_X" }),
    )
  })

  it("session_open passes notifyOnDone and includeLastAssistantText through to createAndSpawn", async () => {
    const { app, orchestrator } = makeApp()
    const subscriberId = "00000000-0000-4000-8000-000000000088"
    const client = await connectClient(app)
    await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-c1-notify-text",
        notifyOnDone: subscriberId,
        includeLastAssistantText: true,
      },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({
        notifyOnDone: subscriberId,
        includeLastAssistantText: true,
      }),
    )
  })

  it("session_open passes roleLabel through to createAndSpawn", async () => {
    const { app, orchestrator } = makeApp()
    const client = await connectClient(app)
    await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/mcp-role-label",
        roleLabel: "planner",
      },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ roleLabel: "planner" }),
    )
  })

  it("session_close on idle deletes the agent", async () => {
    const { app, registry } = makeApp()
    const client = await connectClient(app)
    const opened = JSON.parse(
      toolText(
        await client.callTool({
          name: "session_open",
          arguments: { cli: "cursor", cwd: "/tmp/mcp-c1-close" },
        }),
      ),
    ) as { agent: string }
    const closed = await client.callTool({
      name: "session_close",
      arguments: { agent: opened.agent },
    })
    await client.close()
    expect(isToolError(closed)).toBe(false)
    expect(await registry.get(opened.agent)).toBeFalsy()
  })

  it("session_close refuses when turnState is calling-tool unless force", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const client = await connectClient(app)
    const opened = JSON.parse(
      toolText(
        await client.callTool({
          name: "session_open",
          arguments: { cli: "cursor", cwd: "/tmp/mcp-c1-busy" },
        }),
      ),
    ) as { agent: string }
    const host = agentSessionRegistry.hosts.get(opened.agent)
    if (host) host.state.turnState = "calling-tool"

    const refused = await client.callTool({
      name: "session_close",
      arguments: { agent: opened.agent },
    })
    expect(isToolError(refused)).toBe(true)
    expect(toolText(refused)).toMatch(/turnState=calling-tool/)
    expect(await registry.get(opened.agent)).toBeDefined()

    const forced = await client.callTool({
      name: "session_close",
      arguments: { agent: opened.agent, force: true },
    })
    await client.close()
    expect(isToolError(forced)).toBe(false)
    expect(await registry.get(opened.agent)).toBeFalsy()
  })

  it("session_close of a missing agent is already-closed success", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const result = await client.callTool({
      name: "session_close",
      arguments: { agent: "does-not-exist" },
    })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { alreadyClosed?: boolean }
    expect(body.alreadyClosed).toBe(true)
  })
})

describe("session_send / session_state (slice session-bus-mcp C2)", () => {
  async function openCursor(client: Client, cwd: string): Promise<{ agent: string }> {
    const result = await client.callTool({
      name: "session_open",
      arguments: { cli: "cursor", cwd },
    })
    expect(isToolError(result)).toBe(false)
    return JSON.parse(toolText(result)) as { agent: string }
  }

  it("session_send waits for prompt and returns stopReason plus assistant text", async () => {
    const { app, agentSessionRegistry } = makeApp()
    const client = await connectClient(app)
    const opened = await openCursor(client, "/tmp/mcp-c2-send")
    const sent = await client.callTool({
      name: "session_send",
      arguments: { agent: opened.agent, prompt: "hello-c2" },
    })
    await client.close()
    expect(isToolError(sent)).toBe(false)
    const body = JSON.parse(toolText(sent)) as {
      stopReason?: string
      text?: string
      running?: boolean
    }
    expect(body.running).toBeUndefined()
    expect(body.stopReason).toBe("end_turn")
    expect(body.text).toBe("echo:hello-c2")
    const host = agentSessionRegistry.hosts.get(opened.agent)
    expect(host?.prompt).toHaveBeenCalledWith(`sess-${opened.agent}`, "hello-c2")
  })

  it("session_send noWait returns {running:true} without waiting for prompt", async () => {
    const { app, agentSessionRegistry } = makeApp()
    const client = await connectClient(app)
    const opened = await openCursor(client, "/tmp/mcp-c2-nowait")
    const host = agentSessionRegistry.hosts.get(opened.agent)
    let resolvePrompt: () => void = () => {}
    if (host) {
      host.prompt = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePrompt = resolve
          }),
      )
    }
    const sent = await client.callTool({
      name: "session_send",
      arguments: { agent: opened.agent, prompt: "later", noWait: true },
    })
    await client.close()
    expect(isToolError(sent)).toBe(false)
    expect(JSON.parse(toolText(sent))).toEqual({ running: true })
    resolvePrompt()
  })

  it("session_send timeout returns {running:true} and leaves the turn running", async () => {
    const { app, agentSessionRegistry } = makeApp()
    const client = await connectClient(app)
    const opened = await openCursor(client, "/tmp/mcp-c2-timeout")
    const host = agentSessionRegistry.hosts.get(opened.agent)
    if (host) host.prompt = vi.fn(() => new Promise(() => {}))
    const sent = await client.callTool({
      name: "session_send",
      arguments: { agent: opened.agent, prompt: "hang", timeoutSec: 0.05 },
    })
    await client.close()
    expect(isToolError(sent)).toBe(false)
    expect(JSON.parse(toolText(sent))).toEqual({ running: true })
  })

  it("session_send applies sets via setConfigOption before prompt", async () => {
    const { app, agentSessionRegistry } = makeApp()
    const client = await connectClient(app)
    const opened = await openCursor(client, "/tmp/mcp-c2-sets")
    await client.callTool({
      name: "session_send",
      arguments: {
        agent: opened.agent,
        prompt: "hi",
        sets: { model: "fast" },
      },
    })
    await client.close()
    const host = agentSessionRegistry.hosts.get(opened.agent)
    expect(host?.setConfigOption).toHaveBeenCalledWith("model", "fast")
    expect(host?.prompt).toHaveBeenCalled()
  })

  it("session_state default omits commands; fields ['*'] includes them", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const opened = await openCursor(client, "/tmp/mcp-c2-state")
    const def = JSON.parse(
      toolText(
        await client.callTool({
          name: "session_state",
          arguments: { agent: opened.agent },
        }),
      ),
    ) as Record<string, unknown>
    expect(def.sessionId).toBe(`sess-${opened.agent}`)
    expect(def.turnState).toBe("idle")
    expect(def).not.toHaveProperty("commands")
    expect(def).not.toHaveProperty("messages")

    const full = JSON.parse(
      toolText(
        await client.callTool({
          name: "session_state",
          arguments: { agent: opened.agent, fields: ["*"] },
        }),
      ),
    ) as { commands?: unknown[] }
    await client.close()
    expect(full.commands).toEqual([{ name: "huge-commands-blob" }])
  })

  it("session_state missing agent is an error", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const result = await client.callTool({
      name: "session_state",
      arguments: { agent: "ghost" },
    })
    await client.close()
    expect(isToolError(result)).toBe(true)
    expect(toolText(result)).toMatch(/agent not found/)
  })
})

describe("agent-identity-mcp (C2/C3)", () => {
  it("session_open derives parentAgentId from X-Drive-Coding-Agent header", async () => {
    const { app, registry, orchestrator } = makeApp()
    const parent = await registry.create({ cliKind: "cursor", cwd: "/tmp/parent" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: parent.id })
    await client.callTool({
      name: "session_open",
      arguments: { cli: "cursor", cwd: "/tmp/child", publicUrl: "http://127.0.0.1:4055" },
    })
    await client.close()
    expect(orchestrator.createAndSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ parentAgentId: parent.id }),
    )
  })

  it("session_open rejects conflicting header parent and explicit parent", async () => {
    const { app, registry } = makeApp()
    const parentA = await registry.create({ cliKind: "cursor", cwd: "/tmp/a" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: parentA.id })
    const result = await client.callTool({
      name: "session_open",
      arguments: {
        cli: "cursor",
        cwd: "/tmp/child",
        parent: "other-parent",
        publicUrl: "http://127.0.0.1:4055",
      },
    })
    await client.close()
    expect(isToolError(result)).toBe(true)
    expect(toolText(result)).toMatch(/conflicts/)
  })

  it("session_subscribe registers a subscriber on the event bus", async () => {
    const { app, registry } = makeApp()
    const target = await registry.create({ cliKind: "cursor", cwd: "/tmp/target-sub" })
    const subscriber = await registry.create({ cliKind: "cursor", cwd: "/tmp/subscriber" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: subscriber.id })
    const result = await client.callTool({
      name: "session_subscribe",
      arguments: { agent: target.id },
    })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { ok: boolean; agent: string; subscriber: string }
    expect(body.ok).toBe(true)
    expect(body.agent).toBe(target.id)
    expect(body.subscriber).toBe(subscriber.id)
  })

  it("session_subscribe without includeLastAssistantText defaults options to false", async () => {
    const { app, registry, eventBus } = makeApp()
    const target = await registry.create({ cliKind: "cursor", cwd: "/tmp/target-sub-default" })
    const subscriber = await registry.create({ cliKind: "cursor", cwd: "/tmp/subscriber-default" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: subscriber.id })
    await client.callTool({
      name: "session_subscribe",
      arguments: { agent: target.id },
    })
    await client.close()
    expect(eventBus.optionsOf(target.id, subscriber.id)).toEqual({
      includeLastAssistantText: false,
    })
  })

  it("session_subscribe with includeLastAssistantText sets bus options", async () => {
    const { app, registry, eventBus } = makeApp()
    const target = await registry.create({ cliKind: "cursor", cwd: "/tmp/target-sub-flag" })
    const subscriber = await registry.create({ cliKind: "cursor", cwd: "/tmp/subscriber-flag" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: subscriber.id })
    await client.callTool({
      name: "session_subscribe",
      arguments: { agent: target.id, includeLastAssistantText: true },
    })
    await client.close()
    expect(eventBus.optionsOf(target.id, subscriber.id)).toEqual({
      includeLastAssistantText: true,
    })
  })

  it("notify_parent appears only for caller with parent", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const parent = await registry.create({ cliKind: "cursor", cwd: "/tmp/parent-np" })
    const child = await registry.create({
      cliKind: "cursor",
      cwd: "/tmp/child-np",
      parentAgentId: parent.id,
    })

    const anonClient = await connectClient(app)
    const anonTools = (await anonClient.listTools()).tools.map((t) => t.name)
    await anonClient.close()
    expect(anonTools).not.toContain("notify_parent")

    const childClient = await connectClient(app, { [AGENT_ID_HEADER]: child.id })
    const childTools = (await childClient.listTools()).tools.map((t) => t.name)
    expect(childTools).toContain("notify_parent")

    const notified = await childClient.callTool({
      name: "notify_parent",
      arguments: { text: "hello parent" },
    })
    await childClient.close()
    expect(isToolError(notified)).toBe(false)
    const parentHost = agentSessionRegistry.hosts.get(parent.id)
    expect(parentHost?.prompt).toHaveBeenCalledOnce()
    const delivered = String(parentHost?.prompt.mock.calls[0]?.[1] ?? "")
    expect(delivered).toContain("hello parent")
    expect(delivered).toContain(child.id)
    expect(delivered).toContain("<drive-coding-msg")
  })

  it("session_send wraps prompt when caller identity header resolves", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const caller = await registry.create({
      cliKind: "cursor",
      cwd: "/tmp/caller-wrap",
      roleLabel: "caller-role",
    })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: caller.id })
    const openedResult = await client.callTool({
      name: "session_open",
      arguments: { cli: "cursor", cwd: "/tmp/target-wrap" },
    })
    const opened = JSON.parse(toolText(openedResult)) as { agent: string }
    await client.callTool({
      name: "session_send",
      arguments: { agent: opened.agent, prompt: "payload", noWait: true },
    })
    await client.close()
    const host = agentSessionRegistry.hosts.get(opened.agent)
    expect(host?.prompt).toHaveBeenCalledOnce()
    const delivered = String(host?.prompt.mock.calls[0]?.[1] ?? "")
    expect(delivered).toContain("<drive-coding-msg")
    expect(delivered).toContain(caller.id)
    expect(delivered).toContain("caller-role")
    expect(delivered).toContain("payload")
  })

  it("session_send leaves prompt plain without resolved caller", async () => {
    const { app, agentSessionRegistry } = makeApp()
    const client = await connectClient(app, {
      [AGENT_ID_HEADER]: "00000000-0000-4000-8000-000000000099",
    })
    const openedResult = await client.callTool({
      name: "session_open",
      arguments: { cli: "cursor", cwd: "/tmp/anon-send" },
    })
    const opened = JSON.parse(toolText(openedResult)) as { agent: string }
    await client.callTool({
      name: "session_send",
      arguments: { agent: opened.agent, prompt: "plain-only", noWait: true },
    })
    await client.close()
    const host = agentSessionRegistry.hosts.get(opened.agent)
    expect(host?.prompt).toHaveBeenCalledWith(`sess-${opened.agent}`, "plain-only")
  })
})

describe("session_whoami (slice mcp-whoami)", () => {
  afterEach(() => {
    delete process.env[DRIVE_CODING_AGENT_ID_ENV]
  })

  it("listTools includes session_whoami without caller header", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const { tools } = await client.listTools()
    await client.close()
    expect(tools.map((t) => t.name)).toContain("session_whoami")
  })

  it("without header returns isError", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(true)
    expect(toolText(result)).toMatch(new RegExp(AGENT_ID_HEADER))
  })

  it("unknown header id returns isError", async () => {
    const { app } = makeApp()
    const client = await connectClient(app, {
      [AGENT_ID_HEADER]: "00000000-0000-4000-8000-000000000099",
    })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(true)
  })

  it("registered caller returns agent equal to header uuid", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-self" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as {
      agent: string
      cliKind: string
      cwd: string
      hasParent: boolean
    }
    expect(body.agent).toBe(agent.id)
    expect(body.cliKind).toBe("cursor")
    expect(body.cwd).toBe("/tmp/whoami-self")
    expect(body.hasParent).toBe(false)
  })

  it("two agents: header of A returns A.id not B.id", async () => {
    const { app, registry } = makeApp()
    const agentA = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-a" })
    await registry.create({ cliKind: "codex", cwd: "/tmp/whoami-b" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agentA.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { agent: string; cliKind: string }
    expect(body.agent).toBe(agentA.id)
    expect(body.cliKind).toBe("cursor")
  })

  it("ENV DRIVE_CODING_AGENT_ID alone does not invent identity", async () => {
    const { app, registry } = makeApp()
    const agentA = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-env" })
    const envOnlyId = "00000000-0000-4000-8000-000000000088"
    process.env[DRIVE_CODING_AGENT_ID_ENV] = envOnlyId

    const anonClient = await connectClient(app)
    const anonResult = await anonClient.callTool({ name: "session_whoami", arguments: {} })
    await anonClient.close()
    expect(isToolError(anonResult)).toBe(true)

    const headerClient = await connectClient(app, { [AGENT_ID_HEADER]: agentA.id })
    const headerResult = await headerClient.callTool({ name: "session_whoami", arguments: {} })
    await headerClient.close()
    expect(isToolError(headerResult)).toBe(false)
    const body = JSON.parse(toolText(headerResult)) as { agent: string }
    expect(body.agent).toBe(agentA.id)
    expect(body.agent).not.toBe(envOnlyId)
  })

  it("includes parentAgentId and sessionId when present", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const parent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-parent" })
    const child = await registry.create({
      cliKind: "cursor",
      cwd: "/tmp/whoami-child",
      parentAgentId: parent.id,
    })
    agentSessionRegistry.hosts.set(child.id, {
      state: {
        sessionId: `sess-${child.id}`,
        turnState: "idle",
        modes: {},
        configOptions: [],
        title: "",
        status: "connected",
        lastTurnError: null,
        pending: { permission: null, elicitation: null },
        commands: [],
        messages: [],
      },
      prompt: vi.fn(),
      cancelActiveTurn: vi.fn(() => "no-active-turn"),
      setConfigOption: vi.fn(),
    })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: child.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as {
      agent: string
      hasParent: boolean
      parentAgentId?: string
      sessionId?: string
    }
    expect(body.agent).toBe(child.id)
    expect(body.hasParent).toBe(true)
    expect(body.parentAgentId).toBe(parent.id)
    expect(body.sessionId).toBe(`sess-${child.id}`)
  })

  it("includes openedByEmail when present on caller record", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({
      cliKind: "cursor",
      cwd: "/tmp/whoami-email",
      openedByEmail: "user@example.com",
    })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { openedByEmail?: string }
    expect(body.openedByEmail).toBe("user@example.com")
  })

  it("omits openedByEmail when not set on caller record", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-no-email" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { openedByEmail?: string }
    expect(body).not.toHaveProperty("openedByEmail")
  })
})

describe("session_whoami runtime envelope (slice mcp-whoami-runtime)", () => {
  it("includes backend.pid equal to process.pid and backend.memory.rssMB > 0", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-backend" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as {
      agent: string
      backend?: {
        pid: number
        port: number
        memory?: { rssMB: number; heapUsedMB: number; rssBudgetMB: number; overBudget: boolean }
      }
    }
    expect(body.agent).toBe(agent.id)
    expect(body.backend?.pid).toBe(process.pid)
    expect(typeof body.backend?.memory?.rssMB).toBe("number")
    expect(body.backend?.memory?.rssMB).toBeGreaterThan(0)
    expect(body.backend?.port).toBe(4000)
  })

  it("backend.port comes from urlConfig not getSelfBaseUrl", async () => {
    const env: NodeJS.ProcessEnv = {}
    const app = new Hono()
    const registry = createInMemoryAgentRegistry()
    registerMcpHttp(app, {
      registry,
      orchestrator: makeOrchestrator(registry),
      agentSessionRegistry: makeStubSessionRegistry(),
      env,
      urlConfig: { port: 4007, host: "127.0.0.1" },
      eventBus: createAgentEventBus(),
    })
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-port" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { backend?: { port: number } }
    expect(body.backend?.port).toBe(4007)
  })

  it("with cli running: runtime.cliPid is a number and memory has proc source", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-runtime" })
    vi.mocked(agentSessionRegistry.getRuntimeInfo).mockReturnValue({
      pid: 250735,
      attached: true,
      busy: false,
      lastMessageAt: Date.now(),
      lastSeenAt: Date.now(),
      via: "http",
    })
    const rssSpy = vi
      .spyOn(readProcessRssMod, "readProcessRss")
      .mockReturnValue({ rssMB: 1840, source: "proc" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    rssSpy.mockRestore()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as {
      runtime?: {
        cliPid: number
        attached: boolean
        busy: boolean
        via: string
        memory: { rssMB: number; source: string } | null
        source?: string
      }
    }
    expect(typeof body.runtime?.cliPid).toBe("number")
    expect(body.runtime?.cliPid).toBe(250735)
    expect(body.runtime?.attached).toBe(true)
    expect(body.runtime?.via).toBe("http")
    expect(body.runtime?.memory).toEqual(
      expect.objectContaining({ rssMB: expect.any(Number), source: "proc" }),
    )
    expect(body.runtime).not.toHaveProperty("memorySource")
  })

  it("without runtime info: runtime.memory null and source unavailable", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-no-rt" })
    vi.mocked(agentSessionRegistry.getRuntimeInfo).mockReturnValue(null)
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as {
      runtime?: { cliPid: null; memory: null; source: string }
    }
    expect(body.runtime?.cliPid).toBeNull()
    expect(body.runtime?.memory).toBeNull()
    expect(body.runtime?.source).toBe("unavailable")
  })

  it("publicBaseUrl omitted when urlConfig.publicBaseUrl unset", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-pub" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { backend?: { publicBaseUrl?: string } }
    expect(body.backend).toBeDefined()
    expect(body.backend).not.toHaveProperty("publicBaseUrl")
  })

  it("publicBaseUrl from urlConfig when set", async () => {
    const env: NodeJS.ProcessEnv = {}
    const app = new Hono()
    const registry = createInMemoryAgentRegistry()
    registerMcpHttp(app, {
      registry,
      orchestrator: makeOrchestrator(registry),
      agentSessionRegistry: makeStubSessionRegistry(),
      env,
      urlConfig: { port: 4000, host: "127.0.0.1", publicBaseUrl: "https://public.example.com" },
      eventBus: createAgentEventBus(),
    })
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/whoami-pub-set" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(false)
    const body = JSON.parse(toolText(result)) as { backend?: { publicBaseUrl?: string } }
    expect(body.backend?.publicBaseUrl).toBe("https://public.example.com")
  })
})

describe("session_surface (slice mcp-surface-tool)", () => {
  afterEach(() => {
    delete process.env[DRIVE_CODING_AGENT_ID_ENV]
  })

  it("listTools includes session_surface without caller header", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const { tools } = await client.listTools()
    await client.close()
    expect(tools.map((t) => t.name)).toContain("session_surface")
  })

  it("without header returns isError", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const result = await client.callTool({ name: "session_surface", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(true)
    expect(toolText(result)).toMatch(new RegExp(AGENT_ID_HEADER))
  })

  it("unknown header id returns isError", async () => {
    const { app } = makeApp()
    const client = await connectClient(app, {
      [AGENT_ID_HEADER]: "00000000-0000-4000-8000-000000000098",
    })
    const result = await client.callTool({ name: "session_surface", arguments: {} })
    await client.close()
    expect(isToolError(result)).toBe(true)
  })

  it("registered caller gets the surface prompt as plain text", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/surface-self" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })
    const result = await client.callTool({ name: "session_surface", arguments: {} })
    await client.close()

    expect(isToolError(result)).toBe(false)
    const text = toolText(result)
    // The caller must be able to act on this without a second lookup:
    // who it is, how to reach the BE, and how to hand the user a file.
    expect(text).toContain(agent.id)
    expect(text).toContain("/api/mcp")
    expect(text).toContain("/api/fs/file")
    // Text, not JSON — a stringified body would escape every newline.
    expect(text).not.toMatch(/^\s*[{[]/)
    expect(text).toContain("\n")
  })
})

describe("session memory MCP tools (slice session-memory C1)", () => {
  it("session_note_set without header returns isError", async () => {
    const { app } = makeApp()
    const client = await connectClient(app)
    const result = await client.callTool({
      name: "session_note_set",
      arguments: { text: "hello" },
    })
    await client.close()
    expect(isToolError(result)).toBe(true)
    expect(toolText(result)).toMatch(new RegExp(AGENT_ID_HEADER))
  })

  it("session_note_set with header → whoami returns userNotes", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/memory-note" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })

    const setResult = await client.callTool({
      name: "session_note_set",
      arguments: { text: "shared note" },
    })
    expect(isToolError(setResult)).toBe(false)

    const whoami = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    expect(isToolError(whoami)).toBe(false)
    const body = JSON.parse(toolText(whoami)) as { userNotes?: string }
    expect(body.userNotes).toBe("shared note")
  })

  it("session_field_set merges keys without replacing the map", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/memory-fields" })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })

    await client.callTool({
      name: "session_field_set",
      arguments: { key: "a", value: "1" },
    })
    await client.callTool({
      name: "session_field_set",
      arguments: { key: "b", value: "2" },
    })

    const whoami = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    const body = JSON.parse(toolText(whoami)) as { sessionFields?: Record<string, string> }
    expect(body.sessionFields).toEqual({ a: "1", b: "2" })
  })

  it("session_field_delete removes one key", async () => {
    const { app, registry } = makeApp()
    const agent = await registry.create({ cliKind: "cursor", cwd: "/tmp/memory-delete" })
    await registry.update(agent.id, { sessionFields: { keep: "yes", drop: "no" } })
    const client = await connectClient(app, { [AGENT_ID_HEADER]: agent.id })

    await client.callTool({
      name: "session_field_delete",
      arguments: { key: "drop" },
    })

    const whoami = await client.callTool({ name: "session_whoami", arguments: {} })
    await client.close()
    const body = JSON.parse(toolText(whoami)) as { sessionFields?: Record<string, string> }
    expect(body.sessionFields).toEqual({ keep: "yes" })
  })
})

// Merge regression: both policies must run before an enveloped send has effects.
describe("scoped envelope MCP integration", () => {
  afterEach(resetScopePolicyForTests)

  it.each([
    { update: "deny", message: "allow", allowed: false },
    { update: "allow", message: "deny", allowed: false },
    { update: "allow", message: "allow", allowed: true },
  ] as const)("update=$update message=$message", async ({ update, message, allowed }) => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const caller = await registry.create({ cliKind: "cursor", cwd: "/tmp/mcp-caller" })
    const target = await registry.create({ cliKind: "cursor", cwd: "/tmp/mcp-target" })
    setScopePolicyOverride({ update, message })
    const client = await connectClient(app, {
      [AGENT_ID_HEADER]: caller.id,
      [SCOPE_HEADER]: issueToken(caller.id),
    })
    const prompt = "merge & <body>"
    try {
      const result = await client.callTool({
        name: "session_send",
        arguments: { agent: target.id, prompt, sets: { model: "fast" }, noWait: true },
      })
      expect(isToolError(result)).toBe(!allowed)
      if (!allowed) {
        expect(agentSessionRegistry.getOrCreateHost).not.toHaveBeenCalled()
        expect(agentSessionRegistry.hosts.size).toBe(0)
      } else {
        const host = agentSessionRegistry.hosts.get(target.id)
        expect(host?.setConfigOption).toHaveBeenCalledWith("model", "fast")
        expect(host?.prompt).toHaveBeenCalledWith(
          `sess-${target.id}`,
          serializeDriveMessage({
            source: "agent",
            sender: { id: caller.id },
            body: prompt,
          }),
        )
      }
    } finally {
      await client.close()
    }
  })
})

describe("agent_cancel binding", () => {
  afterEach(() => {
    resetScopePolicyForTests()
    resetAllowAlwaysGrantsForTests()
  })

  it("rejects bad input and the old tool name before looking up any host", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const { id: agentId } = await registry.create({ cwd: "/fixture", cliKind: "claude" })
    const client = await connectClient(app)
    try {
      for (const args of [
        {},
        { agentId: "" },
        { agent: agentId },
        { agentId, agent: agentId },
        { agentId, subscriber: agentId },
        { agentId, force: true },
      ]) {
        const result = await client.callTool({ name: "agent_cancel", arguments: args })
        expect(isToolError(result), JSON.stringify(args)).toBe(true)
      }
      const legacy = await client.callTool({
        name: "session_cancel",
        arguments: { agentId },
      })
      expect(isToolError(legacy)).toBe(true)
      expect(agentSessionRegistry.getHost).not.toHaveBeenCalled()
      expect(agentSessionRegistry.getOrCreateHost).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })

  it("reports a missing agent and returns a no-op for a registered agent with no host or an idle host", async () => {
    const { app, registry, agentSessionRegistry } = makeApp()
    const { id: agentId } = await registry.create({ cwd: "/fixture", cliKind: "claude" })
    const client = await connectClient(app)
    const call = (id: string) =>
      client.callTool({ name: "agent_cancel", arguments: { agentId: id } })
    const noOp = { ok: true, agentId, outcome: "no-active-turn" }
    try {
      const missing = await call(crypto.randomUUID())
      expect(isToolError(missing)).toBe(true)
      expect(toolText(missing)).toBe("agent not found")
      expect(agentSessionRegistry.getHost).not.toHaveBeenCalled()
      expect(JSON.parse(toolText(await call(agentId)))).toEqual(noOp)
      expect(agentSessionRegistry.getOrCreateHost).not.toHaveBeenCalled()
      await agentSessionRegistry.getOrCreateHost(agentId)
      vi.mocked(agentSessionRegistry.getOrCreateHost).mockClear()
      expect(JSON.parse(toolText(await call(agentId)))).toEqual(noOp)
      expect(agentSessionRegistry.hosts.get(agentId)?.cancelActiveTurn).toHaveBeenCalledOnce()
      expect(agentSessionRegistry.getOrCreateHost).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })

  it.each(["permanent send grant", "reply grant"])(
    "uses message scope before host lookup and accepts a %s",
    async (grant) => {
      const { app, registry, agentSessionRegistry } = makeApp()
      const caller = await registry.create({ cwd: "/fixture", cliKind: "claude" })
      const target = await registry.create({ cwd: "/fixture", cliKind: "claude" })
      await agentSessionRegistry.getOrCreateHost(target.id)
      vi.mocked(agentSessionRegistry.getOrCreateHost).mockClear()
      const host = agentSessionRegistry.hosts.get(target.id)
      if (!host) throw new Error("Target host fixture did not start")
      host.state.turnState = "responding"
      setScopePolicyOverride({ message: "deny", update: "allow", close: "deny" })
      const client = await connectClient(app, { [SCOPE_HEADER]: issueToken(caller.id) })
      const call = () =>
        client.callTool({ name: "agent_cancel", arguments: { agentId: target.id } })
      try {
        const denied = await call()
        expect(isToolError(denied)).toBe(true)
        expect(toolText(denied)).toContain("scope-denied")
        expect(agentSessionRegistry.getHost).not.toHaveBeenCalled()
        expect(host.cancelActiveTurn).not.toHaveBeenCalled()
        expect(host.state.turnState).toBe("responding")

        if (grant === "permanent send grant") {
          recordAllowAlwaysGrant(caller.id, target.id, "send")
        } else {
          recordReplyGrant(caller.id, target.id)
        }
        expect(JSON.parse(toolText(await call()))).toEqual({
          ok: true,
          agentId: target.id,
          outcome: "cancel-requested",
        })
        expect(agentSessionRegistry.getHost).toHaveBeenCalledExactlyOnceWith(target.id)
        expect(host.cancelActiveTurn).toHaveBeenCalledOnce()
        expect(agentSessionRegistry.getOrCreateHost).not.toHaveBeenCalled()
      } finally {
        await client.close()
      }
    },
  )
})

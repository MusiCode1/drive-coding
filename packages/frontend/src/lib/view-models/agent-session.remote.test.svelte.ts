/**
 * agent-session.remote.test.svelte.ts — VM ↔ remote (#view) wiring (C3).
 *
 * Testing: integration (brief §C3)
 *
 * רוב ההתנהגויות נבדקות דרך constructor DI (`new AgentSession({ view: mock })`) —
 * `MockSessionView` (`__fixtures__/mock-session-view.svelte.ts`) מדמה את החוט:
 * `fireUpdate` לאירועי session/update גולמיים (reduce), `applyAndEmit` ל-update-session
 * patches ש-reduce לא מכיר עליהם (pending/turnState/lastTurnError) — בונים אותם עם
 * `applyPendingRequest`/`clearPendingRequest`/`applyTurnEnd` מ-core, בדיוק כמו ה-remote
 * contract harness ב-C1 (לא patches מפוברקים ידנית).
 *
 * `attachRemote` עצמו (HTTP `createAgent` + SSE `createRemoteView`) נבדק ישירות רק
 * במסלול כשל-מהיר (sessionId===null) — `$lib/adapters/agents-api` ממוקק ברמת המודול,
 * ו-`global.fetch` ממוקק לבקשת ה-SSE. שאר הטסטים לא צריכים למקק HTTP כלל.
 *
 * ─── slice view-switch C3 (integration) ───
 */

import {
  applyPendingRequest,
  applyTurnEnd,
  applyTurnStart,
  clearPendingRequest,
  createInitialSessionState,
} from "@drive-coding/core/session"
import { toWireText } from "@drive-coding/core/session/testing"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createAgent, deleteAgent, notifySessionAttached } from "$lib/adapters/agents-api"
import type { Settings } from "$lib/view-models/settings.svelte"

vi.mock("$lib/adapters/agents-api", () => ({
  createAgent: vi.fn().mockResolvedValue({ agentId: "remote-test-agent" }),
  deleteAgent: vi.fn().mockResolvedValue(undefined),
  notifySessionAttached: vi.fn().mockResolvedValue(undefined),
  listAgents: vi.fn().mockResolvedValue([]),
  patchAgent: vi.fn().mockResolvedValue(undefined),
}))

// ─── Import after mocks ───────────────────────────────────────────────────────

import { MockSessionView } from "./__fixtures__/mock-session-view.svelte"
import { AgentSession } from "./agent-session.svelte"

// ─── helpers ────────────────────────────────────────────────────────────────

function delay(ms = 10): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeSettingsMock(): Settings {
  return { setLastConfig: vi.fn() } as unknown as Settings
}

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal("location", {
    protocol: "http:",
    host: "localhost:4013",
    origin: "http://localhost:4013",
    search: "",
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// ── sendPrompt ───────────────────────────────────────────────────────────────

describe("AgentSession + remote view — sendPrompt", () => {
  let view: MockSessionView
  let agent: AgentSession

  beforeEach(() => {
    view = new MockSessionView()
    view.connect("remote-sess-1")
    agent = new AgentSession({ view })
    agent._setStatusForTest("connected")
  })

  it("reaches the view as PromptBlocks, meta undefined, no local bubble, sets waiting", async () => {
    await agent.sendPrompt("hello there")

    expect(view.promptMock).toHaveBeenCalledWith([{ type: "text", text: "hello there" }], undefined)
    expect(agent.bubbles).toHaveLength(0) // ה-BE מסנתז את בועת-המשתמש — לא כאן
    // 🔴 turnState נשאר waiting אחרי שה-promise נפתר — ה-202 אינו סוף התור
    expect(agent.turnState).toBe("waiting")
  })

  it("a patch with turnState:'idle' brings turnState down to idle (via the BE, not the RPC response)", async () => {
    await agent.sendPrompt("hello")
    expect(agent.turnState).toBe("waiting")

    view.applyAndEmit({ version: 1, op: "update-session", changes: { turnState: "idle" } })
    await delay()

    expect(agent.turnState).toBe("idle")
  })

  it("a prompt rejection (HTTP failure) sets session.error — not #setStatus('error')", async () => {
    view.promptMock.mockRejectedValueOnce(
      new Error("RemoteSessionView: POST .../rpc failed with status 500"),
    )

    await agent.sendPrompt("hello")

    expect(agent.error).toContain("prompt failed")
    // ⚠️ status="error" ב-remote היה נועל sendPrompt לצמיתות — ה-SessionHost חי לגמרי
    expect(agent.status).toBe("connected")
  })

  // ─── slice remote-images C2: image support (r3) ───
  it("image-only send in remote mode — sends PromptBlocks with image block (r3: supported)", async () => {
    await agent.sendPrompt("", { attachments: [{ mimeType: "image/png", dataBase64: "AA==" }] })

    expect(view.promptMock).toHaveBeenCalledWith(
      [{ type: "image", mimeType: "image/png", data: "AA==" }],
      undefined,
    )
    expect(agent.error).toBeNull() // r3: no error — images supported in remote
    expect(agent.turnState).toBe("waiting")
  })

  it("text + attachments in remote mode — sends PromptBlocks without warning (r3)", async () => {
    await agent.sendPrompt("hello", {
      attachments: [{ mimeType: "image/png", dataBase64: "AA==" }],
    })

    expect(view.promptMock).toHaveBeenCalledWith(
      [
        { type: "text", text: "hello" },
        { type: "image", mimeType: "image/png", data: "AA==" },
      ],
      undefined,
    )
    expect(agent.error).toBeNull() // r3: no warning
  })
})

// ── cancelTurn ────────────────────────────────────────────────────────────────

describe("AgentSession + remote view — cancelTurn", () => {
  it("resolves pending permission (view.respond) + calls view.cancel() + sets idle", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-2")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    const { patches } = applyPendingRequest(view.state, {
      kind: "permission",
      value: { requestId: 1, params: { options: [] } as never },
    })
    view.applyAndEmit(patches[0]!)
    await delay()
    expect(agent.pendingPermission).not.toBeNull()

    // turnState חייב not-idle כדי ש-cancelTurn לא יחזור מוקדם
    view.applyAndEmit({ version: 2, op: "update-session", changes: { turnState: "waiting" } })
    await delay()
    expect(agent.turnState).toBe("waiting")

    await agent.cancelTurn()

    expect(view.respondMock).toHaveBeenCalledWith(1, { outcome: { outcome: "cancelled" } })
    expect(agent.pendingPermission).toBeNull()
    expect(view.cancelMock).toHaveBeenCalled()
    expect(agent.turnState).toBe("idle")
  })
})

// ── applyConfigOption ────────────────────────────────────────────────────────

describe("AgentSession + remote view — applyConfigOption", () => {
  it("routes 'mode' to view.setMode when no configOptions match", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-3")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    await agent.applyConfigOption("mode", "ask")

    expect(view.setModeMock).toHaveBeenCalledWith("ask")
  })

  it("routes to view.setConfigOption when an option with matching id exists", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-4")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")
    view.applyAndEmit({
      version: 1,
      op: "update-session",
      changes: {
        configOptions: [
          { id: "verbosity", category: "other", name: "Verbosity", type: "boolean", value: false },
        ] as never,
      },
    })
    await delay()

    await agent.applyConfigOption("verbosity", true)

    expect(view.setConfigOptionMock).toHaveBeenCalledWith("verbosity", true)
  })

  it("model with no configOptions match routes to view.setSessionModel", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-5")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    await agent.applyConfigOption("model", "claude-opus")

    expect(view.setSessionModelMock).toHaveBeenCalledWith("claude-opus")
  })

  it("unknown configId with no match is a silent skip — no RPC sent", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-6")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    await agent.applyConfigOption("unknown-thing", "x")

    expect(view.setConfigOptionMock).not.toHaveBeenCalled()
    expect(view.setModeMock).not.toHaveBeenCalled()
    expect(view.setSessionModelMock).not.toHaveBeenCalled()
  })
})

// ── pending sync + guard-זהות ───────────────────────────────────────────────

describe("AgentSession + remote view — pending sync (guard-זהות)", () => {
  it("pending syncs, the shim routes respond(), and a replayed patch does not reopen an answered dialog", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-7")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    const req = applyPendingRequest(view.state, {
      kind: "permission",
      value: { requestId: 5, params: { options: [] } as never },
    })
    view.applyAndEmit(req.patches[0]!)
    await delay()
    expect(agent.pendingPermission).not.toBeNull()
    expect(agent.pendingPermission?.requestId).toBe(5)

    // המשתמשת עונה — ה-shim אמור לנתב ל-view.respond ולסמן #answeredPermissionId
    agent.pendingPermission?.resolve({ outcome: { outcome: "selected", optionId: "allow_once" } })
    await delay()
    expect(view.respondMock).toHaveBeenCalledWith(5, {
      outcome: { outcome: "selected", optionId: "allow_once" },
    })

    // ה-BE מנקה את ה-pending בתשובה (patch אמיתי, לא ידני)
    const cleared = clearPendingRequest(req.state, "permission", 5)
    view.applyAndEmit(cleared.patches[0]!)
    await delay()
    expect(agent.pendingPermission).toBeNull()

    // patch שהיה באוויר (אותו requestId, שוב "פתוח") — לא אמור לפתוח מחדש דיאלוג שנענה
    view.applyAndEmit(req.patches[0]!)
    await delay()
    expect(agent.pendingPermission).toBeNull()
  })

  it("pending carries both permission and elicitation fields on the same patch (non-deep-merge trap)", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-8")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    const permReq = applyPendingRequest(view.state, {
      kind: "permission",
      value: { requestId: 1, params: { options: [] } as never },
    })
    view.applyAndEmit(permReq.patches[0]!)
    await delay()
    expect(agent.pendingPermission).not.toBeNull()

    const elicReq = applyPendingRequest(permReq.state, {
      kind: "elicitation",
      value: { requestId: 2, params: { mode: "form" } as never },
    })
    view.applyAndEmit(elicReq.patches[0]!)
    await delay()

    // שני ה-pending חייבים לשרוד יחד — עדות ל-"pending חייב לשאת את שני השדות תמיד"
    expect(agent.pendingPermission).not.toBeNull()
    expect(agent.pendingElicitation).not.toBeNull()
  })
})

// ── lastTurnError → session.error ──────────────────────────────────────────

describe("AgentSession + remote view — lastTurnError", () => {
  it("lastTurnError syncs to session.error, and clearing it (null) clears the banner it wrote", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-9")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    const ended = applyTurnEnd(view.state, { message: "tool crashed", at: Date.now() })
    view.applyAndEmit(ended.patches[0]!)
    await delay()

    expect(agent.error).toContain("tool crashed")

    // applyTurnEnd על state שכבר idle+error הוא no-op ל-lastTurnError בלי מעבר דרך
    // waiting קודם (brief C1 כלל 3: מונע מחיקה בשקט של lastTurnError ע"י cancel-אחרי-כשל).
    const started = applyTurnStart(ended.state)
    view.applyAndEmit(started.patches[0]!)
    await delay()
    const cleared = applyTurnEnd(started.state)
    view.applyAndEmit(cleared.patches[0]!)
    await delay()

    expect(agent.error).toBeNull()
  })

  it("does not clear a warning whose origin isn't lastTurnError (e.g. 'reply failed')", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-10")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    agent.error = "reply failed"

    // applyTurnEnd על state שכבר idle+null הוא no-op (brief C1 כלל) — עוברים דרך
    // applyTurnStart קודם (waiting, lastTurnError:null) כדי שה-patch הבא יהיה אמיתי.
    const started = applyTurnStart(view.state)
    view.applyAndEmit(started.patches[0]!)
    await delay()
    const ended = applyTurnEnd(started.state)
    view.applyAndEmit(ended.patches[0]!)
    await delay()

    // "reply failed" לא מקורו ב-lastTurnError sync — שורד
    expect(agent.error).toBe("reply failed")
  })
})

// ── attachRemote — כשל-מהיר ─────────────────────────────────────────────────

describe("AgentSession — attachRemote fast-fail", () => {
  it("fails fast when the BE snapshot carries no sessionId — #cleanup runs, status=error", async () => {
    const encoder = new TextEncoder()
    const snapshot = createInitialSessionState({ sessionId: null })
    const sseText = toWireText([{ event: "snapshot", data: JSON.stringify(snapshot) }])
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/events")) {
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(encoder.encode(sseText))
            // keepOpen — לא סוגרים כדי לא להצית reconnect-loop עם setTimeout אמיתי
          },
        })
        return { ok: true, status: 200, body } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response
    })
    vi.stubGlobal("fetch", fetchMock)

    const agent = new AgentSession()
    await agent.attachRemote({ transport: "http", cwd: "/ws", cliKind: "claude" })

    expect(agent.status).toBe("error")
    expect(agent.error).toContain("did not provide a sessionId")
  })

  it("full flow: attachRemote succeeds (real sessionId) → applyConfigOption persists via #cliKind", async () => {
    const encoder = new TextEncoder()
    const snapshot = createInitialSessionState({ sessionId: "remote-sess-full" })
    const sseText = toWireText([{ event: "snapshot", data: JSON.stringify(snapshot) }])
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/events")) {
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(encoder.encode(sseText))
            // keepOpen — לא סוגרים כדי לא להצית reconnect-loop עם setTimeout אמיתי
          },
        })
        return { ok: true, status: 200, body } as unknown as Response
      }
      if (String(url).includes("/rpc")) {
        return { ok: true, status: 202, json: async () => ({ version: 1 }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response
    })
    vi.stubGlobal("fetch", fetchMock)

    const settings = makeSettingsMock()
    const agent = new AgentSession({ settings })
    await agent.attachRemote({ transport: "http", cwd: "/ws", cliKind: "claude" })

    expect(agent.status).toBe("connected")
    expect(agent.cwd).toBe("/ws") // attachRemote מציב גם cwd וגם #cliKind (כמו attach)

    await agent.applyConfigOption("mode", "ask")

    expect(settings.setLastConfig).toHaveBeenCalledWith("claude", "mode", "ask")
  })
})

// ── attachRemote — cold parity עם ה-WS (slice http-cold-parity, §4 Commit 0) ─────

/**
 * שער אדום→ירוק לסלייס http-cold-parity. שלושה טסטים (A/B/C) חייבים ליפול על
 * b0ec7640 מיד; טסט D ירוק על הבסיס מהסיבה הלא-נכונה (#sessionId===null עוצר את
 * #doReconnect מוקדם) — הוא נופל רק אחרי §4/Commit 1#1-4 (בלי #5), ורק אז מקבל
 * את השומר שמחזיר אותו לירוק. ר' הבריף §4/Commit 0 + §4/Commit 1#5.
 */
describe("AgentSession — attachRemote cold parity (slice http-cold-parity C0)", () => {
  // 🔴 צורת ACP מקובעת (ר' הבריף §4/Commit 0) — id="claude-mode" (לא "mode") כדי
  // ש-#isValidChoice יעבור דרך ה-flatten האמיתי של type:"select", לא דרך ה-fallback
  // המתירני (availableValues בלי type הוא ירוק-שקרי).
  const ACP_OPTION = {
    id: "claude-mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: "manual",
    options: [
      { value: "auto", name: "Auto" },
      { value: "manual", name: "Manual" },
    ],
  }

  function makeSettingsWithLastConfig(): Settings {
    return {
      lastConfig: { claude: { "claude-mode": "auto" } },
      setLastConfig: vi.fn(),
    } as unknown as Settings
  }

  /** אותו דפוס fetchMock כמו ב-"attachRemote fast-fail" — SSE keepOpen + לוכד גופי /rpc. */
  function sseFetchWithRpcCapture(snapshot: unknown): {
    fetchMock: ReturnType<typeof vi.fn>
    rpcBodies: unknown[]
  } {
    const encoder = new TextEncoder()
    const sseText = toWireText([{ event: "snapshot", data: JSON.stringify(snapshot) }])
    const rpcBodies: unknown[] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/events")) {
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(encoder.encode(sseText))
            // keepOpen — לא סוגרים כדי לא להצית reconnect-loop עם setTimeout אמיתי
          },
        })
        return { ok: true, status: 200, body } as unknown as Response
      }
      if (String(url).includes("/rpc")) {
        if (init?.body) rpcBodies.push(JSON.parse(init.body as string))
        return { ok: true, status: 202, json: async () => ({ version: 1 }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response
    })
    return { fetchMock, rpcBodies }
  }

  it("A: agent.sessionId מאמץ את ה-sessionId מה-snapshot אחרי attachRemote", async () => {
    const snapshot = createInitialSessionState({ sessionId: "probe-sess" })
    const { fetchMock } = sseFetchWithRpcCapture(snapshot)
    vi.stubGlobal("fetch", fetchMock)

    const agent = new AgentSession()
    await agent.attachRemote({ transport: "http", cwd: "/ws", cliKind: "claude" })

    expect(agent.sessionId).toBe("probe-sess")
  })

  it("B: שחזור-הבחירות שולח RPC אמיתי עם configId+value מהסנאפשוט", async () => {
    const snapshot = {
      ...createInitialSessionState({ sessionId: "probe-sess-b" }),
      configOptions: [ACP_OPTION] as never,
    }
    const { fetchMock, rpcBodies } = sseFetchWithRpcCapture(snapshot)
    vi.stubGlobal("fetch", fetchMock)

    const settings = makeSettingsWithLastConfig()
    const agent = new AgentSession({ settings })
    await agent.attachRemote({ transport: "http", cwd: "/ws", cliKind: "claude" })
    await delay()

    expect(rpcBodies).toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({ configId: "claude-mode", value: "auto" }),
      }),
    )
  })

  it("C: systemPrompt שהועבר ל-attachRemote מגיע ל-createAgent", async () => {
    const snapshot = createInitialSessionState({ sessionId: "probe-sess-c" })
    const { fetchMock } = sseFetchWithRpcCapture(snapshot)
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(createAgent).mockClear()

    const agent = new AgentSession()
    // ⚠️ משתנה, לא object literal inline — כדי שה-excess-property-check לא ייכשל
    // typecheck על הבסיס (החתימה כאן היא עדיין דו-פרמטרית; ר' subtyping מבני).
    const input = { cwd: "/ws", cliKind: "claude", systemPrompt: "You are terse and helpful." }
    await agent.attachRemote({ ...input, transport: "http" })

    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ systemPrompt: "You are terse and helpful." }),
      undefined,
      "http://localhost:4013",
    )
  })
})

// ── attachRemoteToLiveAgent — warm reconnect ב-remote (slice remote-warm-reconnect C3) ──

describe("AgentSession — attachRemoteToLiveAgent", () => {
  /** SSE body עם snapshot — אותו דפוס כמו טסטי attachRemote למעלה (keepOpen). */
  function sseFetchFor(
    snapshot: unknown,
    extra?: { onReply?: (body: unknown) => void },
  ): {
    fetchMock: ReturnType<typeof vi.fn>
  } {
    const encoder = new TextEncoder()
    const sseText = toWireText([{ event: "snapshot", data: JSON.stringify(snapshot) }])
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/events")) {
        const body = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(encoder.encode(sseText))
            // keepOpen — לא סוגרים כדי לא להצית reconnect-loop עם setTimeout אמיתי
          },
        })
        return { ok: true, status: 200, body } as unknown as Response
      }
      if (String(url).includes("/reply")) {
        extra?.onReply?.(init?.body ? JSON.parse(init.body as string) : undefined)
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response
    })
    return { fetchMock }
  }

  // ── slice empty-session-sync ──
  // סשן **חדש** הוא ריק ⇒ אין reset patch ⇒ הסנכרון שבתוך לולאת ה-patches
  // לא רץ לעולם. התוצאה: אין מוד/מודל ואין כפתור תמונה, עד שנטענת היסטוריה.
  // דווח ע"י המשתמשת ב-2026-08-15.
  it("empty session snapshot still syncs metadata (configOptions + capabilities)", async () => {
    const configOptions = [
      { id: "mode", name: "Mode", category: "mode", currentValue: "manual", availableValues: [] },
      { id: "model", name: "Model", category: "model", currentValue: "opus", availableValues: [] },
    ]
    const snapshot = {
      ...createInitialSessionState({ sessionId: "fresh-1" }),
      version: 3,
      // ⚠️ ללא messages — זה כל העניין. סשן חדש.
      configOptions,
      capabilities: {
        mcp: false,
        compact: false,
        commands: false,
        usage: false,
        configOptions: true,
        rename: false,
        thinkingTokens: false,
        image: true,
        systemPrompt: "unsupported",
      },
    }
    const { fetchMock } = sseFetchFor(snapshot)
    vi.stubGlobal("fetch", fetchMock)

    const agent = new AgentSession()
    await agent.attachRemoteToLiveAgent({
      transport: "http",
      agentId: "fresh",
      cwd: "/ws",
      cliKind: "claude",
    })
    await delay()

    expect(agent.bubbles).toHaveLength(0) // באמת ריק
    expect(agent.configOptions).toHaveLength(2) // ⚠️ מוד ומודל
    expect(agent.capabilities?.image).toBe(true) // ⚠️ כפתור התמונה
    expect(agent.supportsImageInput).toBe(true)
  })

  // ── slice http-state-gaps C4 ──
  // refreshQuota ב-remote היה **מוחק** את המכסה: אין #ext (הוא נבנה מעל #client
  // שאינו קיים ב-remote), ולכן #doRefreshQuota נפל ל-`quota = null` ודרס ערך
  // תקין שהגיע מה-snapshot. הטסט מוודא שהערך שורד.
  it("C4: refreshQuota in remote does NOT wipe quota that arrived from the state channel", async () => {
    const quota = {
      provider: "claude",
      windows: [
        {
          id: "w1",
          period: { kind: "calendar" as const, unit: "month" as const },
          consumption: { kind: "percentage" as const, usedPct: 37 },
          resetsAtMs: null,
        },
      ],
    }
    const snapshot = {
      ...createInitialSessionState({ sessionId: "sess-q" }),
      version: 9,
      // ⚠️ חייבת להיות היסטוריה: #syncFromViewState נקרא רק בתוך לולאת ה-patches,
      // וסנאפשוט של סשן ריק אינו מייצר reset patch ⇒ שום מטא-דאטה לא מסונכרן.
      // חזרה לסשן היא ממילא תמיד עם היסטוריה, אז זה גם המצב המציאותי.
      messages: [
        { id: "m_0", role: "user", messageId: null, segments: [{ id: "s_0", text: "hi" }] },
      ],
      nextMessageSeq: 1,
      nextSegmentSeq: 1,
      // ⚠️ capabilities חייב להיות מלא — אובייקט חלקי מפיל את ולידציית הסנאפשוט
      // והוא נדחה בשלמותו. וגם: בלי usage:true, refreshQuota יוצא מוקדם
      // והטסט היה עובר מעצמו בלי לבדוק כלום.
      capabilities: {
        mcp: false,
        compact: false,
        commands: false,
        usage: true,
        configOptions: false,
        rename: false,
        thinkingTokens: false,
        image: false,
      },
      quota,
    }
    const { fetchMock } = sseFetchFor(snapshot)
    vi.stubGlobal("fetch", fetchMock)

    const agent = new AgentSession()
    await agent.attachRemoteToLiveAgent({
      transport: "http",
      agentId: "live-q",
      cwd: "/ws",
      cliKind: "claude",
    })
    await delay()

    // ⚠️ טענה ישירה: בלעדיה, הסרת ההשמה ל-#sessionId לא נתפסת — refreshQuota
    // פשוט יוצא מוקדם, המכסה שורדת, והטסט עובר מהסיבה הלא-נכונה.
    expect(agent._sessionIdForTest()).toBe("sess-q")
    expect(agent.quota).toEqual(quota) // הגיע מהמצב

    await agent.refreshQuota() // פתיחת הפופאובר
    await delay()

    expect(agent.quota).toEqual(quota) // ⚠️ שרד — זו כל הבדיקה
    expect(agent.quotaLoading).toBe(false)
  })

  it("success: view created with the agentId — no createAgent — bubbles populated with the exact history", async () => {
    const messages = [
      { id: "m_0", role: "user", messageId: null, segments: [{ id: "s_0", text: "what is up" }] },
      {
        id: "m_1",
        role: "assistant",
        messageId: "p1",
        segments: [{ id: "s_1", text: "hello back" }],
      },
    ]
    const snapshot = {
      ...createInitialSessionState({ sessionId: "warm-sess-1" }),
      version: 9,
      messages,
      nextMessageSeq: 2,
      nextSegmentSeq: 2,
    }
    const { fetchMock } = sseFetchFor(snapshot)
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(createAgent).mockClear()
    vi.mocked(notifySessionAttached).mockClear()

    const agent = new AgentSession()
    await agent.attachRemoteToLiveAgent({
      transport: "http",
      agentId: "live-agent-1",
      cwd: "/ws",
      cliKind: "claude",
    })

    expect(agent.status).toBe("connected")
    expect(agent.agentId).toBe("live-agent-1") // מ-input, לא מ-createAgent
    expect(agent.cwd).toBe("/ws")
    expect(createAgent).not.toHaveBeenCalled() // ❌ בלי createAgent — ה-host קיים ב-BE
    expect(notifySessionAttached).not.toHaveBeenCalled() // ❌ ה-BE הוא הבעלים (דווח ב-C1)

    // hydration: ה-bubbles מאוכלסים בדיוק-ההיסטוריה מה-snapshot (reset patch אחד)
    await delay()
    expect(agent.bubbles).toHaveLength(2)
    expect(agent.bubbles[0]).toMatchObject({
      kind: "user",
      id: "m_0",
      segments: [{ id: "s_0", text: "what is up" }],
    })
    expect(agent.bubbles[1]).toMatchObject({
      kind: "message",
      id: "m_1",
      segments: [{ id: "s_1", text: "hello back" }],
    })
    // רגרסיית כפילות חייבת להיכשל רועשת: כל message בדיוק פעם אחת
    expect(agent.bubbles.filter((b) => b.id === "m_0")).toHaveLength(1)
    expect(agent.bubbles.filter((b) => b.id === "m_1")).toHaveLength(1)
  })

  it("snapshot without sessionId → fast-fail: error surfaced, status=error, view closed", async () => {
    // pending permission ב-snapshot — close() שולח POST /reply עם cancelled; זה
    // ה-side-effect המדיד שה-view נסגר (close מבצע round-trip של ביטול pending).
    const replyBodies: unknown[] = []
    const snapshot = {
      ...createInitialSessionState({ sessionId: null }),
      pending: { permission: { requestId: 9, params: {} }, elicitation: null },
    }
    const { fetchMock } = sseFetchFor(snapshot, { onReply: (b) => replyBodies.push(b) })
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(createAgent).mockClear()
    vi.mocked(deleteAgent).mockClear()

    const agent = new AgentSession()
    await agent.attachRemoteToLiveAgent({
      transport: "http",
      agentId: "live-agent-2",
      cwd: "/ws",
      cliKind: "claude",
    })

    expect(agent.status).toBe("error")
    expect(agent.error).toContain("did not provide a sessionId")
    expect(createAgent).not.toHaveBeenCalled()
    // view.close() רץ — ה-pending בוטל דרך POST /reply
    expect(replyBodies).toContainEqual(
      expect.objectContaining({ kind: "permission", requestId: 9 }),
    )
    // הסוכן החי שרד: keepAgent — deleteAgent לא נקרא (סטייה מתועדת מהבריף)
    expect(deleteAgent).not.toHaveBeenCalled()
  })

  it("duplication guard: status connected → throws, and no cleanup runs before the throw", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-guard")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    await expect(
      agent.attachRemoteToLiveAgent({
        transport: "http",
        agentId: "x",
        cwd: "/ws",
        cliKind: "claude",
      }),
    ).rejects.toThrow(/cannot attach/)

    // אין cleanup לפני ה-throw — ה-view הקודם לא נסגר, ה-status לא נדרס
    expect(view.closeMock).not.toHaveBeenCalled()
    expect(agent.status).toBe("connected")
  })

  it("connect failure → status=error (not stuck on connecting), cleanup runs, live agent survives", async () => {
    // 503 מ-GET /events → SSEReader זורק → catch של attachRemoteToLiveAgent
    const fetchMock = vi.fn(
      async (_url: string) => ({ ok: false, status: 503 }) as unknown as Response,
    )
    vi.stubGlobal("fetch", fetchMock)
    vi.mocked(deleteAgent).mockClear()
    vi.mocked(createAgent).mockClear()

    const agent = new AgentSession()
    await agent.attachRemoteToLiveAgent({
      transport: "http",
      agentId: "live-agent-3",
      cwd: "/ws",
      cliKind: "claude",
    })

    expect(agent.status).toBe("error")
    expect(agent.error).toContain("503")
    expect(agent.agentId).toBeNull() // #cleanup רץ (איפוס agentId)
    expect(createAgent).not.toHaveBeenCalled()
    expect(deleteAgent).not.toHaveBeenCalled() // keepAgent — הסוכן החי לא נמחק בכשל-חולף
  })
})

// ── loadSession/switchSession/newSession/attachToLiveAgent — remote routing ──

describe("AgentSession session commands through the view", () => {
  it("switchSession and newSession route through the view", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-11")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    await agent.switchSession({ sessionId: "s", cwd: "/ws", cliKind: "claude" })
    await agent.newSession({ cwd: "/ws", cliKind: "claude" })

    expect(agent.status).toBe("connected")
    expect(view.loadSessionMock).toHaveBeenCalled()
    expect(view.newSessionMock).toHaveBeenCalledWith("/ws")
  })

  it("newSession on remote calls view.newSession, syncs sessionId, clears title", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-13")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")
    agent.sessionTitle = "Old Title"

    await agent.newSession({ cwd: "/ws", cliKind: "claude" })

    expect(view.newSessionMock).toHaveBeenCalledWith("/ws")
    expect(agent.error).toBeNull()
    expect(agent.status).toBe("connected")
    expect(agent.sessionTitle).toBe("")
    expect(agent.sessionId).toBe("remote-new-sess")
  })

  it("newSession remote failure populates session.error and leaves prior sessionId", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-13b")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")
    const sessionIdBefore = agent.sessionId
    view.newSessionMock.mockRejectedValueOnce(new Error("RPC 502"))

    await agent.newSession({ cwd: "/ws", cliKind: "claude" })

    expect(agent.error).toContain("newSession failed")
    expect(agent.sessionId).toBe(sessionIdBefore)
    expect(agent.status).toBe("connected")
  })
})

// ── #cleanup — סוגר ומאפס את #view ──────────────────────────────────────────

describe("AgentSession + remote view — #cleanup teardown", () => {
  it("detach() closes the view and stops routing further patches from it (identity guard)", async () => {
    const view = new MockSessionView()
    view.connect("remote-sess-12")
    const agent = new AgentSession({ view })
    agent._setStatusForTest("connected")

    agent.detach()
    await delay()

    expect(view.closeMock).toHaveBeenCalled()
    expect(agent.status).toBe("idle")

    // patch שנשלח מה-view הישן אחרי detach לא אמור עוד להגיע ל-VM (#view !== view → break)
    const before = agent.bubbles.length
    view.applyAndEmit({
      version: 99,
      op: "add-message",
      message: {
        id: "m_99",
        role: "assistant",
        messageId: null,
        segments: [{ id: "s_0", text: "ghost" }],
      },
    })
    await delay()
    expect(agent.bubbles.length).toBe(before)
  })
})

// ─── slice remote-session-mgmt C5: session management through the #view ───

describe("AgentSession + remote view — session management via #view (remote-session-mgmt C5)", () => {
  let view: MockSessionView
  let agent: AgentSession

  beforeEach(() => {
    view = new MockSessionView()
    view.connect("remote-sess-mgmt")
    agent = new AgentSession({ view })
    agent._setStatusForTest("connected")
  })

  it("listSessions through the view populates sessions (normalized in the view)", async () => {
    view.listSessionsMock.mockResolvedValueOnce({
      capabilities: { list: true, filterByCwd: true, delete: true },
      legacyCanDelete: false,
      sessions: [
        { sessionId: "s-1", cwd: "/a", title: "A", updatedAt: "" },
        { sessionId: "s-2", cwd: "/b", title: "B", updatedAt: "" },
      ],
    })

    await agent.listSessions()

    expect(view.listSessionsMock).toHaveBeenCalledTimes(1)
    expect(agent.sessionsCache.sessions.items).toHaveLength(2)
    expect(agent.sessionsCache.sessions.items[0]?.sessionId).toBe("s-1")
    expect(agent.sessionsCache.error).toBeNull()
  })

  it("listSessions with -32601 → empty list, sessionsError stays gentle/null (like local, no crash)", async () => {
    view.listSessionsMock.mockRejectedValueOnce(
      Object.assign(new Error("Method not found"), { code: -32601 }),
    )

    await agent.listSessions()

    expect(agent.sessionsCache.sessions.items).toEqual([])
    // Gentle handling (DoD): no scary error — the empty list renders.
    expect(agent.sessionsCache.error).toBeNull()
  })

  it("listSessions with a generic error → sessionsError is set", async () => {
    view.listSessionsMock.mockRejectedValueOnce(new Error("network down"))

    await agent.listSessions()

    expect(agent.sessionsCache.error).toContain("network down")
  })

  it("deleteSession with -32601 → false (graceful no-op, button hidden)", async () => {
    view.deleteSessionMock.mockRejectedValueOnce(
      Object.assign(new Error("unsupported"), { code: -32601 }),
    )

    await expect(agent.deleteSession("s-x")).resolves.toBe(false)
    expect(agent.sessionsCache.error).toBeNull()
  })

  it("deleteSession success removes optimistically; deleting the ACTIVE session detaches (wasActive)", async () => {
    // constructor DI does not sync #sessionId from the view — set it explicitly
    agent._setSessionContextForTest({
      sessionId: "remote-sess-mgmt",
      cwd: "/a",
      cliKind: "claude",
    })
    // Make the active session appear in the list.
    view.listSessionsMock.mockResolvedValueOnce({
      capabilities: { list: true, filterByCwd: true, delete: true },
      legacyCanDelete: false,
      sessions: [
        { sessionId: "remote-sess-mgmt", cwd: "/a", title: "", updatedAt: "" },
        { sessionId: "other", cwd: "/b", title: "", updatedAt: "" },
      ],
    })
    await agent.listSessions()
    expect(agent.sessionsCache.sessions.items).toHaveLength(2)

    // Deleting a NON-active session → optimistic removal, no detach
    await expect(agent.deleteSession("other")).resolves.toBe(false)
    expect(agent.sessionsCache.sessions.items).toHaveLength(1)
    expect(view.closeMock).not.toHaveBeenCalled()

    // Deleting the ACTIVE session → wasActive true → detach() (view closed;
    // detach also clears sessions — same as local's onDisconnect pattern)
    await expect(agent.deleteSession("remote-sess-mgmt")).resolves.toBe(true)
    expect(view.closeMock).toHaveBeenCalled()
  })

  it("looks up other pages across all directories without replacing the visible list", async () => {
    const visible = { sessionId: "visible", cwd: "/a", title: "Visible", updatedAt: "" }
    const target = { sessionId: "target", cwd: "/elsewhere", title: "Target", updatedAt: "" }
    const common = {
      capabilities: { list: true, filterByCwd: true, delete: true },
      legacyCanDelete: false,
    }
    view.listSessionsMock
      .mockResolvedValueOnce({ ...common, sessions: [visible], nextCursor: "visible-cursor" })
      .mockResolvedValueOnce({ ...common, sessions: [], nextCursor: "" })
      .mockResolvedValueOnce({ ...common, sessions: [target] })

    await agent.listSessions(false, { cwd: "/a" })
    expect(await agent.findListedSession("target")).toEqual(target)
    expect(view.listSessionsMock.mock.calls).toEqual([[{ cwd: "/a" }], [{}], [{ cursor: "" }]])
    expect(agent.sessionsCache.sessions.items).toEqual([visible])
    expect(agent.sessionsCache.sessions.nextCursor).toBe("visible-cursor")
    expect(agent.supportsSessionDelete).toBe(true)
  })

  it("stops an unfiltered lookup when the provider repeats a cursor", async () => {
    view.listSessionsMock.mockResolvedValue({
      sessions: [],
      capabilities: null,
      legacyCanDelete: false,
      nextCursor: "repeated",
    })
    expect(await agent.findListedSession("missing")).toBeUndefined()
    expect(view.listSessionsMock.mock.calls).toEqual([[{}], [{ cursor: "repeated" }]])
  })

  it("ignores lookup and deletion completions from the detached view", async () => {
    const result = Promise.withResolvers<Awaited<ReturnType<MockSessionView["listSessions"]>>>()
    const deleteResult = Promise.withResolvers<void>()
    view.listSessionsMock.mockReturnValueOnce(result.promise)
    view.deleteSessionMock.mockReturnValueOnce(deleteResult.promise)
    agent._setSessionContextForTest({ sessionId: "target", cwd: "/a", cliKind: "claude" })
    const lookup = agent.findListedSession("target")
    const deletion = agent.deleteSession("target")
    agent.detach()
    deleteResult.reject(new Error("old delete failure"))
    result.resolve({
      sessions: [{ sessionId: "target", cwd: "/a", title: "", updatedAt: "" }],
      capabilities: null,
      legacyCanDelete: true,
    })
    await expect(lookup).resolves.toBeUndefined()
    await expect(deletion).resolves.toBe(false)
    expect(agent.sessionsCache.error).toBeNull()
    expect(agent.supportsSessionDelete).toBe(false)
  })

  it("switchSession calls view.loadSession WITH cwd and syncs sessionId + cwd + title", async () => {
    await agent.switchSession({
      sessionId: "s-target",
      cwd: "/target/cwd",
      cliKind: "claude",
      title: "Target Title",
    })

    expect(view.loadSessionMock).toHaveBeenCalledWith("s-target", "/target/cwd")
    expect(agent.cwd).toBe("/target/cwd")
    expect(agent.sessionTitle).toBe("Target Title")
    expect(agent.isLoadingHistory).toBe(false)
    // #sessionId synced — proven via deleteSession wasActive on the new session
    await expect(agent.deleteSession("s-target")).resolves.toBe(true)
  })

  it("switchSession failure populates session.error and resets isLoadingHistory", async () => {
    view.loadSessionMock.mockRejectedValueOnce(
      new Error("RemoteSessionView: POST .../rpc failed with status 502"),
    )

    await agent.switchSession({ sessionId: "s-bad", cwd: "/x", cliKind: "claude" })

    expect(agent.error).toContain("switchSession failed")
    expect(agent.isLoadingHistory).toBe(false)
  })

  it("switchSession while another switch is in flight is blocked (serial guard)", async () => {
    let releaseLoad!: () => void
    view.loadSessionMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => (releaseLoad = resolve)),
    )

    const first = agent.switchSession({ sessionId: "s-1", cwd: "/a", cliKind: "claude" })
    // isLoadingHistory is true while the first switch awaits — the second must be blocked.
    await expect(
      agent.switchSession({ sessionId: "s-2", cwd: "/b", cliKind: "claude" }),
    ).rejects.toThrow(/cannot switchSession/)

    releaseLoad()
    await first
    expect(view.loadSessionMock).toHaveBeenCalledTimes(1) // the blocked switch never loaded
  })

  it("switchSession when not connected is blocked (serial guard)", async () => {
    agent._setStatusForTest("idle")

    await expect(
      agent.switchSession({ sessionId: "s-x", cwd: "/x", cliKind: "claude" }),
    ).rejects.toThrow(/cannot switchSession/)
    expect(view.loadSessionMock).not.toHaveBeenCalled()
  })
})

// ── #34: plan מגיע ל-FE גם ב-HTTP ────────────────────────────────────────────

/**
 * 🔴 רשימת-המשימות של הסוכן (`plan`) מטופלת ב-VM דרך `reducePlan` — אבל רק
 * בנתיב ה-updates **הגולמיים**, כלומר WS. ב-HTTP ה-VM מקבל `Patch`, והליבה
 * זרקה כל עדכון שלא זיהתה ⇒ `PlanChecklist` (gated על `planStore.order.length`)
 * **לעולם לא נראה במסלול HTTP**.
 *
 * התיקון בשני חלקים: הליבה נושאת כ-`opaque` (`8bb5d3e`), וה-VM מזרים אותם
 * לאותו handler שה-WS משתמש בו. הטסט עובר דרך `fireUpdate` — כלומר דרך
 * `reduce` האמיתי ודרך זרם-ה-patches, בדיוק כמו החוט.
 */
describe("AgentSession + remote view — plan דרך opaque (#34)", () => {
  let view: MockSessionView
  let agent: AgentSession

  beforeEach(() => {
    view = new MockSessionView()
    view.connect("remote-sess-plan")
    agent = new AgentSession({ view })
    agent._setStatusForTest("connected")
  })

  it("🔴 plan שמגיע בזרם-ה-patches ממלא את planStore", async () => {
    expect(agent.planStore.order).toHaveLength(0)

    view.fireUpdate({
      sessionUpdate: "plan",
      entries: [{ content: "לבדוק את הזרם", status: "pending", priority: "high" }],
    })
    await vi.waitFor(() => expect(agent.planStore.order.length).toBeGreaterThan(0))
  })

  it("עדכון שאיש אינו מכיר נישא — ואינו מפיל דבר", async () => {
    view.fireUpdate({ sessionUpdate: "something_from_2027", payload: { a: 1 } })
    await Promise.resolve()
    await Promise.resolve()

    expect(agent.planStore.order).toHaveLength(0)
    expect(agent.bubbles).toHaveLength(0)
  })
})

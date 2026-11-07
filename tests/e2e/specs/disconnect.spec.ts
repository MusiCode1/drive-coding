/**
 * disconnect.spec.ts — רגרסיה ל-Bug D1: `WS closed (1005)` מדומה אחרי ניתוק.
 *
 * ההיסטוריה: לחיצה על ניתוק קוראת ל-`AgentSession.detach()`, שסוגר את ה-WS
 * ומנווט חזרה ל-`/`. הדפדפן סוגר את ה-WS אסינכרונית, ובלי שומר ה-`#detached`
 * (`agent-session.svelte.ts:58/73/88/117`) ה-`onClose` נוחת **אחרי** שה-state
 * נוקה, קובע `session.error = "WS closed (1005)"`, ודף החיבור מציג באנר שגיאה.
 *
 * מקור: `tests/smoke/disconnect.mjs`. מה שונה כאן:
 *   • העוגן אינו `button.disconnect` — **המחלקה הזאת אינה קיימת יותר**
 *     (`SessionOptionsPanel.svelte:291` נושא מחלקות Tailwind בלבד).
 *   • באנר השגיאה נבדק דרך `role="alert"` (`+page.svelte:240`) ולא `[class*="error"]`.
 *   • התעבורה מקובעת ל-WS. בלי blob שמור ברירת המחדל היא HTTP, והבדיקה
 *     הזו אינה מכסה כיבוי HTTP ואינה טוענת שהוא נקי.
 *   • בסיס 2026-11-07 הוא PARTIAL: אסרשן הקונסול נשאר מלא ונכשל על 404
 *     אל `/api/agents/:id`. אין לרכך אותו ואין לסמן את שער המסירה כירוק.
 */
import type { WebSocket } from "@playwright/test"
import { connect } from "../fixtures/connect.ts"
import { expect, test } from "../fixtures/index.ts"

function agentSocketPath(url: string): string | undefined {
  try {
    const path = new URL(url).pathname
    return /^\/ws\/agent\/[^/]+$/.test(path) ? path : undefined
  } catch {
    return undefined
  }
}

type CallFrame = { url?: string; lineNumber?: number; functionName?: string }
type CdpInitiator = {
  type?: string
  url?: string
  lineNumber?: number
  stack?: { callFrames?: CallFrame[] }
}

function formatInitiator(initiator: CdpInitiator | undefined): string {
  if (!initiator) return "unknown"
  const frames = (initiator.stack?.callFrames ?? []).slice(0, 3).map((frame) => {
    const fn = frame.functionName ? `${frame.functionName} ` : ""
    return `${fn}${frame.url ?? "?"}:${frame.lineNumber ?? "?"}`
  })
  const head = `${initiator.type ?? "unknown"} ${initiator.url ?? ""}:${initiator.lineNumber ?? ""}`.trim()
  return frames.length > 0 ? `${head} | ${frames.join(" <- ")}` : head
}

type FailedLoad = {
  method: string
  url: string
  status: number
  resourceType: string
  initiator: string
  msFromDisconnect: number | null
}

/** שהיה אחרי הניתוק — ה-WS close המדומה נוחת בתוך ~שנייה מה-detach. */
const SETTLE_MS = 3000

test("ניתוק חוזר ל-/ בלי באנר שגיאה ובלי שגיאות קונסול", async ({
  page,
  app,
  consoleErrors,
}) => {
  const agentSockets: WebSocket[] = []
  page.on("websocket", (ws) => {
    if (agentSocketPath(ws.url())) agentSockets.push(ws)
  })

  const failedLoads: FailedLoad[] = []
  const requestMeta = new Map<string, { type: string; initiator: string; method: string }>()
  let disconnectAt: number | null = null
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Network.enable")
  cdp.on("Network.requestWillBeSent", (raw) => {
    const ev = raw as {
      requestId?: string
      type?: string
      initiator?: CdpInitiator
      request?: { method?: string }
    }
    if (!ev.requestId) return
    requestMeta.set(ev.requestId, {
      type: ev.type ?? "",
      initiator: formatInitiator(ev.initiator),
      method: ev.request?.method ?? "",
    })
  })
  cdp.on("Network.responseReceived", (raw) => {
    const ev = raw as {
      requestId?: string
      type?: string
      response?: { url?: string; status?: number }
    }
    if (ev.response?.status !== 404 || !ev.requestId) return
    const meta = requestMeta.get(ev.requestId)
    failedLoads.push({
      method: meta?.method ?? "",
      url: ev.response.url ?? "",
      status: ev.response.status,
      resourceType: ev.type ?? meta?.type ?? "",
      initiator: meta?.initiator ?? "unknown",
      msFromDisconnect: disconnectAt === null ? null : Date.now() - disconnectAt,
    })
  })

  // ‏t נגזר מהשפה שהדף באמת עלה בה — ראו i18nForPage.
  const t = await connect(page, app.baseURL, {
    cwd: process.cwd(),
    cli: /^cursor$/i,
    transport: "ws",
  })

  const agentPaths = agentSockets.map((ws) => agentSocketPath(ws.url()))
  expect(agentPaths, "חיבור שיחה אחד אל /ws/agent/:id").toEqual([
    expect.stringMatching(/^\/ws\/agent\/[^/]+$/),
  ])
  expect(agentSockets[0]?.isClosed(), "הסוקט נסגר לפני שהסשן עלה").toBe(false)
  expect(new URL(page.url()).searchParams.has("sessionTransport"), "ניווט WS בלי דגל HTTP").toBe(false)

  // מרגע זה והלאה — כל שגיאה חדשה היא רגרסיה.
  const errorsBefore = consoleErrors.length

  disconnectAt = Date.now()
  await page.getByLabel(t("session.closeSession"), { exact: true }).click()

  await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 })
  await page.waitForTimeout(SETTLE_MS)

  expect(new URL(page.url()).pathname, "חזרה לדף החיבור").toBe("/")

  await expect(page.getByRole("alert"), "אין באנר שגיאה בדף החיבור").toHaveCount(0)

  const fresh = consoleErrors.slice(errorsBefore)
  const agentPath = agentPaths[0] ?? ""
  const loadsAfter = failedLoads.filter((load) => load.msFromDisconnect !== null)
  expect(
    fresh,
    [
      "שגיאות חדשות מאז הניתוק:",
      fresh.join("\n"),
      `agentSocket=${agentPath}`,
      `http404=${JSON.stringify(loadsAfter)}`,
    ].join("\n"),
  ).toEqual([])
})

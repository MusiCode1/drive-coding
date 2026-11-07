/**
 * מקרה שיחה: BE ותיקיית בקרה משלו, ו-BrowserContext חדש עם viewport ו-locale.
 * כרום עצמו יכול להישאר ברמת ה-worker. smoke אינו חולק את ה-app הזה.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test as base, type BrowserContext, type Page, type TestInfo } from "@playwright/test"
import { startApp, type AppTarget } from "./app.ts"
import { bubble, stopButton } from "./chat.ts"
import { connect, type T } from "./connect.ts"
import { httpTurnConsumed, wsTurnConsumed, type TurnScope } from "./consumption.ts"
import { launchContainerChrome, type ContainerChrome } from "./container-chrome.ts"
import {
  createConversationControl,
  type ConversationControl,
  type RecordedEvent,
} from "./conversation-control.ts"
import { releaseConversation, type ConversationReleaseHold } from "./conversation-release.ts"

const agentPath = resolve(fileURLToPath(new URL("./agents/conversation-agent.mjs", import.meta.url)))
const guardPath = resolve(fileURLToPath(new URL("./network-guard.mjs", import.meta.url)))

export type ConversationTransport = "http" | "ws"
export type ConversationViewport = { width: number; height: number }

export type ConversationWires = {
  events: string[]
  rpc: string[]
  wsAgent: string[]
  wsFrames: string[]
  sse: string[]
  sseSeen: number
  blocked: string[]
  consoleErrors: string[]
}

export type ConversationCase = {
  page: Page
  context: BrowserContext
  app: AppTarget
  control: ConversationControl
  controlDir: string
  transport: ConversationTransport
  viewport: ConversationViewport
  wires: ConversationWires
  connectSession: () => Promise<{ t: T; ready: Extract<RecordedEvent, { type: "ready" }> }>
}

type ProjectMeta = { transport?: ConversationTransport; viewport?: ConversationViewport }

function caseShape(testInfo: TestInfo): { transport: ConversationTransport; viewport: ConversationViewport } {
  const meta = testInfo.project.metadata as ProjectMeta
  if ((meta.transport !== "http" && meta.transport !== "ws") || !meta.viewport) {
    throw new Error(`פרויקט ${testInfo.project.name} בלי transport ו-viewport`)
  }
  return { transport: meta.transport, viewport: meta.viewport }
}

async function assertViewport(page: Page, viewport: ConversationViewport): Promise<void> {
  expect(page.viewportSize()).toEqual(viewport)
  const inner = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  expect(inner, "חלון הדפדפן שונה מה-viewport של הפרויקט").toEqual(viewport)
}

async function pullSse(page: Page, wires: ConversationWires): Promise<void> {
  const bag = await page.evaluate(() => {
    const value = Reflect.get(window, "__dcE2eSse")
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : []
  })
  for (let i = wires.sseSeen; i < bag.length; i++) {
    const chunk = bag[i]
    if (chunk !== undefined) wires.sse.push(chunk)
  }
  wires.sseSeen = bag.length
}

export async function markStream(page: Page, wires: ConversationWires): Promise<number> {
  await pullSse(page, wires)
  return wires.sse.reduce((total, chunk) => total + chunk.length, 0)
}

function reasonsAfter(stream: string, after: number): string {
  const reasons = new Set<string>()
  for (const match of stream.slice(after).matchAll(/"stopReason"\s*:\s*"([^"]*)"/g)) {
    if (match[1] !== undefined) reasons.add(match[1])
  }
  return reasons.size === 0 ? "אין" : [...reasons].join(",")
}

export async function waitConsumed(
  page: Page,
  wires: ConversationWires,
  transport: ConversationTransport,
  scope: TurnScope,
  stop: ReturnType<typeof stopButton>,
): Promise<void> {
  if (transport === "ws") {
    await expect
      .poll(() => wsTurnConsumed(wires.wsFrames, scope), {
        message: `אין מסגרת WS עם id ${String(scope.requestId)} ו-stopReason ${scope.stopReason}`,
        timeout: 20_000,
      })
      .toBe(true)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))))
  } else {
    let seenReasons = "אין"
    const pull = async (): Promise<boolean> => {
      await pullSse(page, wires)
      const stream = wires.sse.join("")
      seenReasons = reasonsAfter(stream, scope.after)
      return httpTurnConsumed(stream, scope)
    }
    try {
      await expect.poll(pull, { message: `אין אירוע SSE של התור עם ${scope.stopReason}`, timeout: 20_000 }).toBe(true)
    } catch (err) {
      throw new Error(
        `אין אירוע SSE של התור ${scope.sessionId} עם ${scope.stopReason}. stopReason אחרי הסימון: ${seenReasons}`,
        { cause: err },
      )
    }
  }
  await expect(stop).toBeDisabled()
}

export const test = base.extend<{ conversation: ConversationCase }, { chrome: ContainerChrome }>({
  chrome: [
    async ({}, use) => {
      let chrome: ContainerChrome | undefined
      try {
        chrome = await launchContainerChrome()
        await use(chrome)
      } finally {
        if (chrome) await chrome.dispose()
      }
    },
    { scope: "worker" },
  ],

  conversation: async ({ chrome }, use, testInfo) => {
    const wires: ConversationWires = {
      events: [],
      rpc: [],
      wsAgent: [],
      wsFrames: [],
      sse: [],
      sseSeen: 0,
      blocked: [],
      consoleErrors: [],
    }
    const held: ConversationReleaseHold = { blocked: wires.blocked }
    let failure: unknown
    let pageForShot: Page | undefined
    let contextForClose: BrowserContext | undefined
    let tracingStarted = false
    try {
    const { transport, viewport } = caseShape(testInfo)
    const controlDir = mkdtempSync(join(tmpdir(), "dc-e2e-conv-"))
    const control = createConversationControl(controlDir)
    held.controlDir = controlDir
    held.control = control
    const app = await startApp({
      allowExternal: false,
      preload: [guardPath],
      cliSpecs: { cursor: { bin: process.execPath, args: [agentPath, "--control", controlDir] } },
    })
    held.app = app
    const origin = new URL(app.baseURL).origin
    const context = await chrome.browser.newContext({ viewport, locale: "he-IL" })
    contextForClose = context
    held.context = context
    await context.tracing.start({ screenshots: true, snapshots: true })
    tracingStarted = true
    await context.route("**/*", async (route) => {
      const url = route.request().url()
      if (url.startsWith("data:") || url.startsWith("blob:")) {
        await route.continue()
        return
      }
      let blocked = false
      try {
        const parsed = new URL(url)
        blocked = parsed.origin !== origin || parsed.pathname.startsWith("/proxy/")
      } catch {
        blocked = true
      }
      if (blocked) {
        wires.blocked.push(url.split("?")[0] ?? url)
        await route.abort()
        return
      }
      await route.continue()
    })
    const page = await context.newPage()
    pageForShot = page
    await page.addInitScript(
      ({ key, settings }) => {
        localStorage.setItem(key, JSON.stringify(settings))
      },
      {
        key: "drive-coding-v2-settings",
        settings: {
          locale: "he",
          muted: true,
          screenWakeLock: false,
          sessionTransport: transport,
        },
      },
    )
    // המוצר קורא ל-SSE דרך fetch, לא דרך EventSource, ולכן CDP eventSourceMessageReceived נשאר ריק.
    await page.addInitScript(() => {
      const orig = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const res = await orig(input, init)
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (!/\/api\/agents\/[^/]+\/events(?:\?|$)/.test(url) || !res.body) return res
        const clone = res.clone()
        const body = clone.body
        if (!body) return res
        const reader = body.getReader()
        const dec = new TextDecoder()
        const existing = Reflect.get(window, "__dcE2eSse")
        const bag = Array.isArray(existing) ? existing : []
        Reflect.set(window, "__dcE2eSse", bag)
        void (async () => {
          try {
            for (;;) {
              const step = await reader.read()
              if (step.done) break
              if (step.value) bag.push(dec.decode(step.value, { stream: true }))
            }
          } catch {
            // הזרם נסגר
          }
        })()
        return res
      }
    })
    page.on("console", (msg) => {
      if (msg.type() === "error") wires.consoleErrors.push(`console.error: ${msg.text()} @ ${msg.location().url}`)
    })
    page.on("pageerror", (err) => wires.consoleErrors.push(`pageerror: ${err.message}`))
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname
      if (/^\/api\/agents\/[^/]+\/events$/.test(path)) wires.events.push(path)
      if (/^\/api\/agents\/[^/]+\/rpc$/.test(path)) wires.rpc.push(path)
    })
    page.on("websocket", (ws) => {
      const path = new URL(ws.url()).pathname
      if (!/^\/ws\/agent\/[^/]+$/.test(path)) return
      wires.wsAgent.push(path)
      ws.on("framereceived", (frame) => wires.wsFrames.push(String(frame.payload)))
    })
    const cdp = await context.newCDPSession(page)
    await cdp.send("Network.enable")
    cdp.on("Network.eventSourceMessageReceived", (raw) => {
      const data = (raw as { data?: string }).data
      if (data) wires.sse.push(data)
    })
    await assertViewport(page, viewport)

    const conversation: ConversationCase = {
      page,
      context,
      app,
      control,
      controlDir,
      transport,
      viewport,
      wires,
      connectSession: async () => {
        const t = await connect(page, app.baseURL, {
          cwd: process.cwd(),
          cli: /^cursor$/i,
          transport,
        })
        const ready = await control.waitFor("ready")
        if (ready.type !== "ready") throw new Error("ready חסר")
        expect(await page.evaluate(() => document.documentElement.lang)).toMatch(/^he/i)
        if (transport === "http") {
          expect(wires.events.length, "HTTP לא פתח /events").toBeGreaterThan(0)
          expect(wires.rpc.length, "HTTP לא פתח /rpc").toBeGreaterThan(0)
          expect(wires.wsAgent, "HTTP פתח סוקט שיחה").toEqual([])
          expect(new URL(page.url()).searchParams.get("sessionTransport")).toBe("http")
        } else {
          expect(wires.wsAgent, "WS לא פתח סוקט שיחה אחד").toHaveLength(1)
          expect(wires.events, "WS פתח SSE של שיחה").toEqual([])
          expect(new URL(page.url()).searchParams.has("sessionTransport")).toBe(false)
        }
        return { t, ready }
      },
    }

      try {
        await use(conversation)
      } catch (err) {
        failure = err
      }
    } catch (err) {
      failure = failure ?? err
    } finally {
      const failed = testInfo.status !== "passed" || failure !== undefined
      if (failed && pageForShot) {
        const shot = pageForShot
        held.screenshot = async () => {
          await shot.screenshot({ path: testInfo.outputPath("failure.png") })
        }
      }
      if (tracingStarted && contextForClose) {
        const ctx = contextForClose
        held.stopTracing = () =>
          failed ? ctx.tracing.stop({ path: testInfo.outputPath("trace.zip") }) : ctx.tracing.stop()
      }
      const errors = await releaseConversation(held)
      if (failure !== undefined) {
        errors.unshift(failure instanceof Error ? failure.message : String(failure))
      }
      failure = errors.length > 0 ? new Error(errors.join("\n")) : undefined
    }
    if (failure) throw failure
  },
})

export { bubble, expect }

export function assertPngAndTrace(dir: string): void {
  const png = readFileSync(join(dir, "failure.png"))
  expect(png[0]).toBe(0x89)
  expect(png[1]).toBe(0x50)
  execFileSync("unzip", ["-t", join(dir, "trace.zip")], { stdio: "pipe" })
}

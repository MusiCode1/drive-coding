/**
 * index.ts — ה-`test` של החליפה: BE + כרום-בקונטיינר כ-fixtures ברמת worker,
 * ודף טרי לכל בדיקה.
 *
 * 🛑 `browser.newContext()` על חיבור CDP אינו נתמך בכל הגרסאות, ולכן אנחנו
 * משתמשים בהקשר ברירת-המחדל (כמו `tests/smoke/playlist-nav-chrome.mjs`) ופותחים
 * **דף** חדש לכל בדיקה. הבידוד מגיע מכך שהמופע עצמו טרי וחד-פעמי.
 *
 * ⇒ אין `baseURL` ברמת ההקשר. בדיקות מנווטות דרך `app.baseURL` במפורש.
 */
import { test as base, expect, type Page, type Response } from "@playwright/test"
import { startApp, type AppTarget } from "./app.ts"
import { launchContainerChrome, type ContainerChrome } from "./container-chrome.ts"

type WorkerFixtures = {
  app: AppTarget
  chrome: ContainerChrome
}

type TestFixtures = {
  /** שגיאות קונסול ושגיאות-דף שנצטברו מרגע פתיחת הדף. */
  consoleErrors: string[]
  page: Page
}

async function noteCreatedAgent(res: Response, app: AppTarget): Promise<void> {
  if (res.request().method() !== "POST" || res.status() !== 201) return
  let pathname = ""
  try {
    pathname = new URL(res.url()).pathname
  } catch {
    return
  }
  if (pathname !== "/api/agents") return
  try {
    const body = (await res.json()) as { agentId?: unknown }
    if (typeof body.agentId === "string") app.noteAgent(body.agentId)
  } catch {
    /* גוף שלא נקרא אינו משמיט סוכן משרת בבעלותנו: הניקוי קורא את ה-deployment. */
  }
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  app: [
    async ({}, use) => {
      let app: AppTarget | undefined
      try {
        app = await startApp()
        await use(app)
      } finally {
        if (app) await app.dispose()
      }
    },
    { scope: "worker" },
  ],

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

  consoleErrors: async ({}, use) => {
    await use([])
  },

  page: async ({ chrome, consoleErrors, app }, use) => {
    const context = chrome.browser.contexts()[0] ?? (await chrome.browser.newContext())

    // ⚠️ `newPage` מחזיר `Target crashed` מדי פעם אחרי בדיקות כבדות: הקונטיינר
    // מוגבל ל-3GB עם 2GB מהם shm, והמארח עצמו תחת לחץ. זו קריסת renderer
    // סביבתית ולא באג מוצר — ניסיון שני אחרי שהייה קצרה פותר אותה, ועדיף
    // על retry של בדיקה שלמה (שמריץ מחדש גם חיבור לסוכן).
    let page: Page | undefined
    try {
      try {
        page = await context.newPage()
      } catch (err) {
        if (!String(err).includes("Target crashed")) throw err
        await new Promise((r) => setTimeout(r, 2000))
        page = await context.newPage()
      }

      page.on("response", (res) => {
        void noteCreatedAgent(res, app)
      })
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(`console.error: ${msg.text()}`)
      })
      page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`))

      await use(page)
    } finally {
      if (page) await page.close()
    }
  },
})

export { expect }

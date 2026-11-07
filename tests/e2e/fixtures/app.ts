/**
 * app.ts — יעד הבדיקות: BE אחד שמגיש גם את ה-FE הבנוי.
 *
 * למה פורט אחד ולא שניים: ה-BE מגיש את תוצר הבנייה של ה-FE
 * (`packages/backend/src/boot/app.ts` → `serving static FE`), ולכן אין צורך
 * ב-Vite dev server. זה גם קרוב יותר לפרודקשן, וגם מייתר את המלכודת שבה
 * `FE_URL=http://localhost:5173` היה ברירת-מחדל שגויה — פורט ה-dev של Vite
 * מוקצה ע"י ה-OS (`packages/frontend/vite.config.ts`: "port: OS-assigned").
 *
 * 🛑 פורטים: 4000 הוא ה-BE של הסוכן עצמו ולעולם לא נוגעים בו. אנחנו בוחרים
 * פורט פנוי מ-4120 ומעלה, ומורידים רק את התהליך שאנחנו השקנו.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { createServer } from "node:net"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildBackendEnv,
  closeOwnedAgents,
  closeOwnedDeployment,
  createRunLayout,
  disposeOwned,
  externalBaseDecision,
  removeRunLayout,
  stopChildProcess,
  watchChild,
  type RunLayout,
} from "./isolation.ts"

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")

const PORT_BASE = Number(process.env.E2E_BE_PORT ?? "4120")
const PORT_TRIES = 20
const BOOT_MS = 120_000

/** 🛑 ה-BE של הסוכן. */
const FORBIDDEN_PORTS = new Set([4000])

export type AppTarget = {
  baseURL: string
  /** true כשהשתמשנו במופע חי שלא אנחנו הרמנו — ולכן גם לא נוריד. */
  external: boolean
  /** קיים רק לשרת שהבדיקה הרימה. משמש להוכחת ניקוי אחרי dispose. */
  owned?: { root: string; agentsStoreFile: string; guardLog: string; pid: number | undefined }
  /**
   * רושם סוכן שהבדיקה זיהתה. במופע חי זהו המקור היחיד לניקוי.
   * בשרת בבעלותנו הניקוי מוסיף גם את רשימת ה-deployment, גם אם גוף היצירה לא נקרא.
   */
  noteAgent: (id: string) => void
  dispose: () => Promise<void>
}

export type StartAppOpts = {
  /** false = חליפת השיחה אינה רשאית להיצמד ל-E2E_BASE_URL. */
  allowExternal?: boolean
  /** דריסת CLI. בלי זה השרת בבעלותנו מפנה את cursor אל סוכן ACP מקומי. */
  cliSpecs?: Record<string, { bin: string; args: string[] }>
  /** נתיבי `--preload` של bun, למשל שומר הרשת. */
  preload?: string[]
}

function portFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const srv = createServer()
    srv.once("error", () => res(false))
    srv.once("listening", () => srv.close(() => res(true)))
    srv.listen(port, "127.0.0.1")
  })
}

async function findFreePort(): Promise<number> {
  for (let i = 0; i < PORT_TRIES; i++) {
    const port = PORT_BASE + i
    if (FORBIDDEN_PORTS.has(port)) continue
    if (await portFree(port)) return port
  }
  throw new Error(`no free BE port in ${PORT_BASE}..${PORT_BASE + PORT_TRIES - 1}`)
}

async function healthy(baseURL: string, timeoutMs: number): Promise<boolean> {
  try {
    const res = await fetch(`${baseURL}/api/health`, { signal: AbortSignal.timeout(timeoutMs) })
    return res.ok
  } catch {
    return false
  }
}

/** בונה את ה-FE רק אם התוצר אינו תואם ל-HEAD. אידמפוטנטי וזול בהרצה חוזרת. */
function buildFrontendIfStale(): void {
  execFileSync("node", ["scripts/dc-build-fe.mjs", "--if-stale"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    timeout: 600_000,
  })
}

function fixtureCliSpecs(override: StartAppOpts["cliSpecs"]): Record<string, { bin: string; args: string[] }> {
  if (override) return override
  return {
    cursor: {
      bin: process.execPath,
      args: [resolve(REPO_ROOT, "packages/backend/tests/fixtures/fake-acp-agent.mjs")],
    },
  }
}

export async function startApp(opts: StartAppOpts = {}): Promise<AppTarget> {
  const decision = externalBaseDecision(process.env.E2E_BASE_URL, opts.allowExternal)
  if (decision.mode === "refuse") {
    throw new Error("חליפת השיחה אינה משתמשת ב-E2E_BASE_URL; היא מקימה BE בבעלותה")
  }
  const noted = new Set<string>()
  const noteAgent = (id: string) => {
    noted.add(id)
  }
  if (decision.mode === "external") {
    const existing = process.env.E2E_BASE_URL ?? ""
    if (!(await healthy(existing, 5000))) {
      throw new Error(`E2E_BASE_URL=${existing} did not answer GET /api/health`)
    }
    return {
      baseURL: existing,
      external: true,
      noteAgent,
      dispose: async () => {
        await closeOwnedAgents(existing, [...noted])
      },
    }
  }

  buildFrontendIfStale()

  const port = await findFreePort()
  const baseURL = `http://127.0.0.1:${port}`
  const layout: RunLayout = createRunLayout(REPO_ROOT)
  const cliSpecs = fixtureCliSpecs(opts.cliSpecs)
  const preloads = (opts.preload ?? []).flatMap((file) => ["--preload", file])
  const child: ChildProcess = spawn(
    "bun",
    [
      ...preloads,
      "packages/backend/src/bin/drive-coding.ts",
      "--host",
      "127.0.0.1",
      "--config-json",
      "{}",
      "--secrets",
      layout.secretsFile,
    ],
    {
      cwd: REPO_ROOT,
      env: buildBackendEnv({
        inherit: process.env,
        layout,
        port,
        cliSpecsJson: JSON.stringify(cliSpecs),
        guardLog: opts.preload?.length ? layout.guardLog : undefined,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  )

  const log: string[] = []
  child.stdout?.on("data", (b) => log.push(String(b)))
  child.stderr?.on("data", (b) => log.push(String(b)))

  const watch = watchChild(child)

  const dispose = () =>
    disposeOwned({
      closeAgents: () => closeOwnedDeployment(baseURL, layout.agentsStoreFile, [...noted]),
      stopProcess: () => stopChildProcess(child, watch.exited),
      removeDirs: () => removeRunLayout(layout.root),
    })

  const failBoot = async (reason: string): Promise<never> => {
    try {
      await dispose()
    } catch (err) {
      const cleanup = err instanceof Error ? err.message : String(err)
      throw new Error(`${reason}\ncleanup: ${cleanup}`)
    }
    throw new Error(reason)
  }

  const deadline = Date.now() + BOOT_MS
  while (Date.now() < deadline) {
    const spawnError = watch.spawnError()
    if (spawnError) {
      return failBoot(`BE failed to spawn: ${spawnError.message}. log:\n${log.join("").slice(-4000)}`)
    }
    if (watch.exited()) {
      return failBoot(`BE exited during boot. log:\n${log.join("").slice(-4000)}`)
    }
    if (await healthy(baseURL, 2000)) {
      return {
        baseURL,
        external: false,
        owned: { root: layout.root, agentsStoreFile: layout.agentsStoreFile, guardLog: layout.guardLog, pid: child.pid },
        noteAgent,
        dispose,
      }
    }
    await new Promise((r) => setTimeout(r, 500))
  }

  return failBoot(
    `BE did not become healthy on ${baseURL} within ${BOOT_MS}ms. log:\n${log.join("").slice(-4000)}`,
  )
}

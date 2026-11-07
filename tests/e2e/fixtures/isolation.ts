/**
 * isolation.ts — סביבה וניקוי ייחודיים לכל הרצת E2E.
 *
 * פורט לבדו אינו מבודד סוכנים: DC_DEPLOYMENT ו-DC_DEPLOYMENT_DIR גוברים עליו.
 * הקובץ הזה בונה סביבה מצומצמת וסוגר רק מזהים שההרצה עצמה יצרה.
 */
import { execFile, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

/** משתנים שהתהליך צריך כדי לעלות, ושאינם סודות. */
const ENV_ALLOW = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "SHELL",
  "CI",
] as const

const SECRET_ENV =
  /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PROXY|API_|_API|ONECLI|ANTHROPIC|OPENAI|GEMINI|ELEVEN|AWS_|GOOGLE_)/i

export type RunLayout = {
  id: string
  root: string
  deploymentName: string
  deploymentDir: string
  historyDbFile: string
  agentsStoreFile: string
  secretsFile: string
  cliSpecsFile: string
  guardLog: string
  feStaticDir: string
}

export type ExternalBaseMode = "owned" | "external" | "refuse"

/** 9222–9299 שמור לפרופיל המחובר של הקונטיינר. */
export function isReservedCdpPort(port: number): boolean {
  return port >= 9222 && port <= 9299
}

export function externalBaseDecision(
  existing: string | undefined,
  allowExternal: boolean | undefined,
): { mode: ExternalBaseMode } {
  if (existing === undefined || existing === "") return { mode: "owned" }
  if (allowExternal === false) return { mode: "refuse" }
  return { mode: "external" }
}

export function createRunLayout(repoRoot: string): RunLayout {
  const id = randomUUID()
  const root = mkdtempSync(join(tmpdir(), `dc-e2e-${id.slice(0, 8)}-`))
  const deploymentDir = join(root, "deployment")
  mkdirSync(deploymentDir, { recursive: true, mode: 0o700 })
  const secretsFile = join(root, "secrets.json")
  const cliSpecsFile = join(root, "cli-specs.json")
  writeFileSync(secretsFile, "{}\n")
  writeFileSync(cliSpecsFile, "{}\n")
  return {
    id,
    root,
    deploymentName: `e2e-${id}`,
    deploymentDir,
    historyDbFile: join(root, "history.sqlite"),
    agentsStoreFile: join(deploymentDir, "agents.json"),
    secretsFile,
    cliSpecsFile,
    guardLog: join(root, "net-guard.jsonl"),
    feStaticDir: resolve(repoRoot, "packages/frontend/build"),
  }
}

export function buildBackendEnv(input: {
  inherit: NodeJS.ProcessEnv
  layout: RunLayout
  port: number
  cliSpecsJson?: string
  guardLog?: string
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ENV_ALLOW) {
    const value = input.inherit[key]
    if (value !== undefined && value !== "" && !SECRET_ENV.test(key)) env[key] = value
  }
  const layout = input.layout
  env.PORT = String(input.port)
  env.DC_DEPLOYMENT = layout.deploymentName
  env.DC_DEPLOYMENT_DIR = layout.deploymentDir
  env.HISTORY_DB_FILE = layout.historyDbFile
  env.AGENTS_STORE_FILE = layout.agentsStoreFile
  env.FE_STATIC_DIR = layout.feStaticDir
  env.CLI_SPECS_FILE = layout.cliSpecsFile
  env.AGENT_SIDECAR = "cursor"
  env.LOG_LEVEL = "info"
  if (input.cliSpecsJson !== undefined) env.CLI_SPECS_JSON = input.cliSpecsJson
  if (input.guardLog !== undefined) env.E2E_NET_GUARD_LOG = input.guardLog
  return env
}

const AGENT_ID = /^[\w-]+$/

function idsFromRows(rows: unknown): string[] {
  if (!Array.isArray(rows)) return []
  const ids: string[] = []
  for (const row of rows) {
    if (!row || typeof row !== "object" || !("id" in row)) continue
    const id = row.id
    if (typeof id === "string" && AGENT_ID.test(id)) ids.push(id)
  }
  return ids
}

/** מזהים בקובץ ה-deployment שבבעלות ההרצה. קובץ חסר או שבור הוא רשימה ריקה. */
export function readDeploymentAgentIds(storeFile: string): string[] {
  try {
    const parsed = JSON.parse(readFileSync(storeFile, "utf8")) as { agents?: unknown }
    return idsFromRows(parsed.agents)
  } catch {
    return []
  }
}

/**
 * מופע חי: רק מזהים שהבדיקה רשמה.
 * שרת בבעלותנו: איחוד של קובץ ה-deployment, הרשימה החיה, והמזהים שנרשמו.
 */
export function agentIdsForCleanup(input: {
  external: boolean
  noted: readonly string[]
  deploymentIds: readonly string[]
}): string[] {
  const source = input.external ? input.noted : [...input.deploymentIds, ...input.noted]
  return [...new Set(source)]
}

export async function listLiveAgentIds(
  baseURL: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const res = await fetchImpl(`${baseURL}/api/agents`)
  if (!res.ok) throw new Error(`GET /api/agents HTTP ${res.status}`)
  const body = (await res.json()) as { agents?: unknown }
  return idsFromRows(body.agents)
}

export type ChildWatch = {
  exited: () => boolean
  spawnError: () => Error | undefined
}

/** מאזין ל-exit ול-error. בלי מאזין error, כישלון spawn מפיל את התהליך בלי סיבה שנשמרת. */
export function watchChild(child: ChildProcess): ChildWatch {
  let didExit = false
  let spawnError: Error | undefined
  child.once("exit", () => {
    didExit = true
  })
  child.once("error", (err: Error) => {
    spawnError = err
    didExit = true
  })
  return {
    exited: () => didExit,
    spawnError: () => spawnError,
  }
}

export async function closeOwnedAgents(
  baseURL: string,
  ids: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const errors: string[] = []
  for (const id of ids) {
    if (!AGENT_ID.test(id)) {
      errors.push(`bad agent id ${id}`)
      continue
    }
    try {
      const res = await fetchImpl(`${baseURL}/api/agents/${id}`, { method: "DELETE" })
      if (!res.ok && res.status !== 404) errors.push(`${id} HTTP ${res.status}`)
    } catch (err) {
      errors.push(`${id} ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
      await stopOwnedUnit(id)
    } catch (err) {
      errors.push(`${id} unit ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (errors.length > 0) throw new Error(`cleanup failed: ${errors.join("; ")}`)
}

/**
 * סוגר כל סוכן של ה-deployment שבבעלותנו: הקובץ, הרשימה החיה, וגם מזהה שנרשם.
 * כשל בקריאת הרשימה החיה אינו מוחק את מה שכבר ידוע, והוא נשאר בשגיאה.
 */
export async function closeOwnedDeployment(
  baseURL: string,
  storeFile: string,
  noted: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const errors: string[] = []
  let live: string[] = []
  try {
    live = await listLiveAgentIds(baseURL, fetchImpl)
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
  }
  const ids = agentIdsForCleanup({
    external: false,
    noted,
    deploymentIds: [...readDeploymentAgentIds(storeFile), ...live],
  })
  try {
    await closeOwnedAgents(baseURL, ids, fetchImpl)
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
  }
  if (errors.length > 0) throw new Error(errors.join("\n"))
}

export async function stopOwnedUnit(agentId: string): Promise<void> {
  const unit = `dc-agent-${agentId}.service`
  try {
    await execFileAsync("systemctl", ["--user", "stop", unit], { timeout: 15_000 })
  } catch (err) {
    const stderr =
      err !== null && typeof err === "object" && "stderr" in err
        ? String((err as { stderr?: unknown }).stderr ?? "")
        : ""
    const message = err instanceof Error ? err.message : String(err)
    if (/not loaded|not found|does not exist|Unit .+ not/i.test(`${message}\n${stderr}`)) return
    throw err
  }
}

/** סוגר סוכנים, אחר כך את התהליך, ואז את התיקיות. כשל בכל שלב נאסף ומכשיל בסוף. */
export async function disposeOwned(steps: {
  closeAgents: () => Promise<void>
  stopProcess: () => Promise<void>
  removeDirs: () => Promise<void> | void
}): Promise<void> {
  const errors: unknown[] = []
  try {
    await steps.closeAgents()
  } catch (err) {
    errors.push(err)
  }
  try {
    await steps.stopProcess()
  } catch (err) {
    errors.push(err)
  }
  try {
    await steps.removeDirs()
  } catch (err) {
    errors.push(err)
  }
  if (errors.length > 0) {
    throw new Error(errors.map((err) => (err instanceof Error ? err.message : String(err))).join("\n"))
  }
}

export async function stopChildProcess(child: ChildProcess, exited: () => boolean): Promise<void> {
  if (!child.pid || exited()) return
  child.kill("SIGTERM")
  const deadline = Date.now() + 5_000
  while (!exited() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (!exited()) {
    child.kill("SIGKILL")
    const killDeadline = Date.now() + 2_000
    while (!exited() && Date.now() < killDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  if (!exited()) throw new Error(`process ${child.pid} did not exit`)
}

export function removeRunLayout(root: string): void {
  rmSync(root, { recursive: true, force: true })
}

/**
 * ניקוי מקרה שיחה. כל משאב שכבר נוצר נסגר גם כשצעד קודם נכשל,
 * ושגיאת סגירה נשמרת במקום להיבלע.
 */
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, rmSync } from "node:fs"
import type { AppTarget } from "./app.ts"
import { readDeploymentAgentIds } from "./isolation.ts"

export type ConversationReleaseHold = {
  controlDir?: string
  control?: { dispose(): Promise<void> }
  app?: AppTarget
  context?: { close(): Promise<void> }
  stopTracing?: () => Promise<void>
  screenshot?: () => Promise<void>
  blocked?: readonly string[]
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function readGuard(path: string): { host: string; unexpected?: boolean }[] {
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { host: string; unexpected?: boolean })
}

async function attempt(errors: string[], label: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn()
  } catch (err) {
    errors.push(`${label}: ${messageOf(err)}`)
  }
}

export async function releaseConversation(held: ConversationReleaseHold): Promise<string[]> {
  const errors: string[] = []
  const guardPath = held.app?.owned?.guardLog
  const storeFile = held.app?.owned?.agentsStoreFile
  const root = held.app?.owned?.root
  const pid = held.app?.owned?.pid
  let guard: { host: string; unexpected?: boolean }[] = []
  if (guardPath) {
    try {
      guard = readGuard(guardPath)
    } catch (err) {
      errors.push(`guard: ${messageOf(err)}`)
    }
  }
  const ids = storeFile ? readDeploymentAgentIds(storeFile) : []

  if (held.screenshot) await attempt(errors, "screenshot", () => held.screenshot?.())
  if (held.stopTracing) await attempt(errors, "tracing", () => held.stopTracing?.())
  if (held.context) await attempt(errors, "context.close", () => held.context?.close())
  if (held.app) await attempt(errors, "app.dispose", () => held.app?.dispose())
  if (held.control) await attempt(errors, "control.dispose", () => held.control?.dispose())
  if (held.controlDir) {
    await attempt(errors, "controlDir", () => {
      rmSync(held.controlDir ?? "", { recursive: true, force: true })
    })
  }
  if (root && existsSync(root)) errors.push(`תיקיית ההרצה נשארה: ${root}`)
  if (pid !== undefined) {
    try {
      process.kill(pid, 0)
      errors.push(`תהליך ה-BE עודנו חי: ${pid}`)
    } catch {
      // התהליך כבר אינו רץ
    }
  }
  for (const id of ids) {
    const state = spawnSync("systemctl", ["--user", "is-active", `dc-agent-${id}.service`], {
      encoding: "utf8",
    })
    if ((state.stdout ?? "").trim() === "active") errors.push(`היחידה dc-agent-${id}.service עדיין פעילה`)
  }
  const unexpected = guard.filter((line) => line.unexpected === true)
  if (unexpected.length > 0) {
    errors.push(`יעדי רשת לא צפויים: ${unexpected.map((line) => line.host).join(",")}`)
  }
  if (held.blocked && held.blocked.length > 0) {
    errors.push(`בקשות דפדפן חסומות: ${held.blocked.join(",")}`)
  }
  return errors
}

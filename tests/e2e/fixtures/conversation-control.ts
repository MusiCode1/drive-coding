/**
 * בקר קבצים לסוכן השיחה. stdout של הסוכן הוא JSON-RPC בלבד;
 * פקודות ואירועים נכתבים לתיקייה ייחודית, כל אחד בקובץ אטומי.
 */
import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type ConversationStage = "first-chunk" | "second-chunk" | "complete"

export type RecordedEvent =
  | { type: "ready"; runId: string; pid: number; fixtureId: "conversation-agent" }
  | {
      type: "prompt_received"
      runId: string
      turnId: string
      requestId: number | string
      sessionId: string
      text: string
    }
  | {
      type: "chunk_sent"
      runId: string
      turnId: string
      stage: "first-chunk" | "second-chunk"
      text: string
    }
  | { type: "cancel_received"; runId: string; turnId: string; sessionId: string; text: string }
  | {
      type: "turn_ended"
      runId: string
      turnId: string
      requestId: number | string
      stopReason: "end_turn" | "cancelled"
    }
  | { type: "release_suppressed"; runId: string; turnId: string; stage: ConversationStage }

export interface ConversationControl {
  waitFor(event: RecordedEvent["type"], turnId?: string): Promise<RecordedEvent>
  seen(event: RecordedEvent["type"], turnId?: string): boolean
  release(turnId: string, stage: ConversationStage): Promise<void>
  assertPromptCount(expected: number): Promise<void>
  dispose(): Promise<void>
}

const DEFAULT_WAIT_MS = 5_000

function readEvents(controlDir: string): RecordedEvent[] {
  const dir = join(controlDir, "events")
  let names: string[]
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort()
  } catch {
    return []
  }
  const events: RecordedEvent[] = []
  for (const name of names) {
    const raw = readFileSync(join(dir, name), "utf8")
    events.push(JSON.parse(raw) as RecordedEvent)
  }
  return events
}

function writeCommand(controlDir: string, body: unknown): void {
  const dir = join(controlDir, "commands")
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, `${Date.now()}-${randomUUID()}.json`)
  const tmp = `${dest}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(body))
  renameSync(tmp, dest)
}

export function createConversationControl(controlDir: string): ConversationControl {
  mkdirSync(join(controlDir, "events"), { recursive: true })
  mkdirSync(join(controlDir, "commands"), { recursive: true })
  let runId: string | undefined
  let disposed = false
  const delivered = new Set<number>()

  return {
    async waitFor(event, turnId) {
      const deadline = Date.now() + DEFAULT_WAIT_MS
      while (Date.now() < deadline) {
        if (disposed) throw new Error("הבקר נסגר")
        const events = readEvents(controlDir)
        const index = events.findIndex((item, itemIndex) => {
          if (delivered.has(itemIndex)) return false
          if (item.type !== event) return false
          if (turnId !== undefined && (!("turnId" in item) || item.turnId !== turnId)) return false
          return true
        })
        const found = index === -1 ? undefined : events[index]
        if (found && index !== -1) {
          delivered.add(index)
          if (found.type === "ready") runId = found.runId
          return found
        }
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      throw new Error(`timeout waiting for ${event}${turnId ? ` ${turnId}` : ""}`)
    },

    seen(event, turnId) {
      return readEvents(controlDir).some(
        (item) => item.type === event && (turnId === undefined || ("turnId" in item && item.turnId === turnId)),
      )
    },

    async release(turnId, stage) {
      if (!runId) {
        const ready = readEvents(controlDir).find((item) => item.type === "ready")
        if (ready?.type === "ready") runId = ready.runId
      }
      if (!runId) throw new Error("release לפני ready")
      writeCommand(controlDir, { command: "release", runId, turnId, stage })
    },

    async assertPromptCount(expected) {
      const count = readEvents(controlDir).filter((item) => item.type === "prompt_received").length
      if (count !== expected) {
        throw new Error(`prompt count ${count} !== ${expected}`)
      }
    },

    async dispose() {
      disposed = true
    },
  }
}

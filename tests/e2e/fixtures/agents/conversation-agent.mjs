/**
 * סוכן ACP נשלט לבדיקות שיחה. stdout הוא JSON-RPC בלבד.
 * שחרור chunk או סיום turn קורה רק אחרי קובץ פקודה בתיקיית הבקרה.
 * קריאת stdin לא ממתינה לשחרור.
 */
import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

const CHUNK_TEXT = {
  "first-chunk": "E2E-PREFIX",
  "second-chunk": "E2E-SUFFIX",
}
const STAGES = ["first-chunk", "second-chunk", "complete"]

function argValue(flag) {
  const index = process.argv.indexOf(flag)
  if (index === -1 || process.argv[index + 1] === undefined) return undefined
  return process.argv[index + 1]
}

const controlDir = argValue("--control")
if (!controlDir) {
  process.stderr.write("conversation-agent: missing --control\n")
  process.exit(2)
}

const eventsDir = join(controlDir, "events")
const commandsDir = join(controlDir, "commands")
mkdirSync(eventsDir, { recursive: true })
mkdirSync(commandsDir, { recursive: true })

const runId = randomUUID()
let eventSeq = 0
const turns = new Map()
let turnCount = 0
let sessionId = `conv-${runId}`

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function writeEvent(event) {
  eventSeq += 1
  const dest = join(eventsDir, `${String(eventSeq).padStart(6, "0")}.json`)
  const tmp = `${dest}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ ...event, runId }))
  renameSync(tmp, dest)
}

writeEvent({ type: "ready", pid: process.pid, fixtureId: "conversation-agent" })

function promptText(params) {
  const prompt = params?.prompt
  if (typeof prompt === "string") return prompt
  if (!Array.isArray(prompt)) return ""
  return prompt
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("")
}

function rejectSession(message) {
  const given = message.params?.sessionId
  if (typeof given === "string" && given !== "" && given === sessionId) return false
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32602, message: "Invalid sessionId" },
    })
  }
  return true
}

function openTurn(session) {
  for (const turn of turns.values()) {
    if (turn.sessionId === session && !turn.ended) return turn
  }
  return undefined
}

function finishCancelled(turn) {
  if (turn.ended) return
  turn.ended = true
  turn.cancelled = true
  send({ jsonrpc: "2.0", id: turn.requestId, result: { stopReason: "cancelled" } })
  writeEvent({
    type: "turn_ended",
    turnId: turn.turnId,
    requestId: turn.requestId,
    stopReason: "cancelled",
  })
}

function consumeCommands() {
  let names
  try {
    names = readdirSync(commandsDir).filter((name) => name.endsWith(".json")).sort()
  } catch {
    return
  }
  for (const name of names) {
    const full = join(commandsDir, name)
    let command
    try {
      command = JSON.parse(readFileSync(full, "utf8"))
    } catch {
      continue
    }
    rmSync(full, { force: true })
    if (command?.command !== "release" || typeof command.turnId !== "string") continue
    const turn = turns.get(command.turnId)
    if (!turn || turn.cancelled || turn.ended) {
      if (turn) {
        writeEvent({ type: "release_suppressed", turnId: turn.turnId, stage: command.stage })
      }
      continue
    }
    turn.released.add(command.stage)
    turn.notify()
  }
}

function watchCommands() {
  consumeCommands()
  try {
    watch(commandsDir, () => consumeCommands())
  } catch {
    // בלי watch נשאר הסריקה המחזורית
  }
  const timer = setInterval(consumeCommands, 20)
  timer.unref?.()
}

function waitForStage(turn, stage) {
  if (turn.released.has(stage) || turn.cancelled) return Promise.resolve()
  return new Promise((resolve) => {
    const previous = turn.notify
    turn.notify = () => {
      previous()
      if (turn.released.has(stage) || turn.cancelled) resolve()
    }
  })
}

async function driveTurn(turn) {
  for (const stage of STAGES) {
    await waitForStage(turn, stage)
    if (turn.cancelled) {
      finishCancelled(turn)
      return
    }
    if (stage === "complete") {
      turn.ended = true
      send({ jsonrpc: "2.0", id: turn.requestId, result: { stopReason: "end_turn" } })
      writeEvent({
        type: "turn_ended",
        turnId: turn.turnId,
        requestId: turn.requestId,
        stopReason: "end_turn",
      })
      return
    }
    const text = CHUNK_TEXT[stage]
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: turn.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      },
    })
    writeEvent({ type: "chunk_sent", turnId: turn.turnId, stage, text })
  }
}

function handle(message) {
  if (!message || typeof message !== "object") return
  if (message.method === "initialize" && message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: false } },
        authMethods: [],
      },
    })
    return
  }
  if (message.method === "session/new" && message.id !== undefined) {
    sessionId = `conv-${runId}`
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId } })
    return
  }
  if (message.method === "session/load" && message.id !== undefined) {
    if (typeof message.params?.sessionId === "string") sessionId = message.params.sessionId
    send({ jsonrpc: "2.0", id: message.id, result: {} })
    return
  }
  if (message.method === "session/prompt" && message.id !== undefined) {
    if (rejectSession(message)) return
    turnCount += 1
    const turn = {
      turnId: `${runId}-${turnCount}`,
      requestId: message.id,
      sessionId: message.params.sessionId,
      text: promptText(message.params),
      cancelled: false,
      ended: false,
      released: new Set(),
      notify: () => {},
    }
    turns.set(turn.turnId, turn)
    writeEvent({
      type: "prompt_received",
      turnId: turn.turnId,
      requestId: turn.requestId,
      sessionId: turn.sessionId,
      text: turn.text,
    })
    void driveTurn(turn)
    return
  }
  if (message.method === "session/cancel") {
    if (rejectSession(message)) return
    const turn = openTurn(message.params.sessionId)
    if (turn) {
      turn.cancelled = true
      writeEvent({
        type: "cancel_received",
        turnId: turn.turnId,
        sessionId: turn.sessionId,
        text: turn.text,
      })
      turn.notify()
    }
    if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: {} })
    return
  }
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: "Method not found" },
    })
  }
}

watchCommands()

const lines = createInterface({ input: process.stdin })
lines.on("line", (line) => {
  if (line.trim() === "") return
  try {
    handle(JSON.parse(line))
  } catch {
    // שורה שאינה JSON אינה תגובה על stdout
  }
})
lines.on("close", () => process.exit(0))

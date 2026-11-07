import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import test from "node:test"

import { createConversationControl } from "../conversation-control.ts"

const agentPath = resolve(fileURLToPath(new URL("./conversation-agent.mjs", import.meta.url)))

function startAgent() {
  const dir = mkdtempSync(join(tmpdir(), "dc-e2e-conv-"))
  const spec = {
    cursor: { bin: process.execPath, args: [agentPath, "--control", dir] },
  }
  const child = spawn(spec.cursor.bin, spec.cursor.args, {
    stdio: ["pipe", "pipe", "pipe"],
  })
  const stdout = []
  let buffer = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    buffer += chunk
    let nl = buffer.indexOf("\n")
    while (nl !== -1) {
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      nl = buffer.indexOf("\n")
      if (line.trim() === "") continue
      stdout.push(JSON.parse(line))
    }
  })
  const control = createConversationControl(dir)
  const send = (message) => {
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }
  const stop = async () => {
    await control.dispose()
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM")
    rmSync(dir, { recursive: true, force: true })
  }
  return { dir, spec, child, stdout, control, send, stop }
}

async function openSession(harness) {
  harness.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
  harness.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/tmp" } })
  const ready = await harness.control.waitFor("ready")
  return ready
}

test("אין סיום לפני release, וה-chunks יוצאים לפי הסדר", async () => {
  const harness = startAgent()
  try {
    const ready = await openSession(harness)
    assert.equal(ready.fixtureId, "conversation-agent")
    harness.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId: `conv-${ready.runId}`, prompt: [{ type: "text", text: "nonce-a" }] },
    })
    const prompt = await harness.control.waitFor("prompt_received")
    assert.equal(prompt.type, "prompt_received")
    assert.equal(prompt.text, "nonce-a")
    assert.equal(prompt.turnId, `${ready.runId}-1`)
    assert.equal(
      harness.stdout.some((line) => line.id === 3 && line.result),
      false,
    )
    const texts = () =>
      harness.stdout
        .filter((line) => line.method === "session/update")
        .map((line) => line.params.update.content.text)
    const waitTexts = async (expected) => {
      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        const got = texts()
        if (got.length === expected.length && got.every((item, index) => item === expected[index])) return
        await new Promise((resolve) => setTimeout(resolve, 15))
      }
      assert.deepEqual(texts(), expected)
    }
    await harness.control.release(prompt.turnId, "first-chunk")
    const first = await harness.control.waitFor("chunk_sent", prompt.turnId)
    assert.equal(first.type, "chunk_sent")
    assert.equal(first.text, "E2E-PREFIX")
    await waitTexts(["E2E-PREFIX"])
    await harness.control.release(prompt.turnId, "second-chunk")
    const secondChunk = await harness.control.waitFor("chunk_sent", prompt.turnId)
    assert.equal(secondChunk.type, "chunk_sent")
    assert.equal(secondChunk.text, "E2E-SUFFIX")
    await waitTexts(["E2E-PREFIX", "E2E-SUFFIX"])
    await harness.control.release(prompt.turnId, "complete")
    const ended = await harness.control.waitFor("turn_ended", prompt.turnId)
    assert.equal(ended.type, "turn_ended")
    assert.equal(ended.stopReason, "end_turn")
    assert.equal(ended.requestId, 3)
    let result
    const resultDeadline = Date.now() + 2000
    while (Date.now() < resultDeadline) {
      result = harness.stdout.find((line) => line.id === 3 && line.result)
      if (result) break
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    assert.ok(result)
    assert.equal(result.result.stopReason, "end_turn")
  } finally {
    await harness.stop()
  }
})

test("ביטול לפני chunk סוגר את ה-prompt, שחרור נוסף מדוכא, ו-prompt שני עובד", async () => {
  const harness = startAgent()
  try {
    const ready = await openSession(harness)
    const sessionId = `conv-${ready.runId}`
    harness.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "nonce-b" }] },
    })
    const first = await harness.control.waitFor("prompt_received")
    assert.equal(first.type, "prompt_received")
    harness.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })
    const cancelled = await harness.control.waitFor("cancel_received", first.turnId)
    assert.equal(cancelled.type, "cancel_received")
    assert.equal(cancelled.sessionId, sessionId)
    assert.equal(cancelled.text, "nonce-b")
    const ended = await harness.control.waitFor("turn_ended", first.turnId)
    assert.equal(ended.type, "turn_ended")
    assert.equal(ended.stopReason, "cancelled")
    assert.equal(ended.requestId, 3)
    assert.equal(
      harness.stdout.some((line) => line.method === "session/update"),
      false,
    )
    await harness.control.release(first.turnId, "first-chunk")
    const suppressed = await harness.control.waitFor("release_suppressed", first.turnId)
    assert.equal(suppressed.type, "release_suppressed")
    assert.equal(suppressed.stage, "first-chunk")
    harness.send({
      jsonrpc: "2.0",
      id: 4,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "nonce-c" }] },
    })
    const second = await harness.control.waitFor("prompt_received")
    assert.equal(second.type, "prompt_received")
    assert.notEqual(second.turnId, first.turnId)
    assert.equal(second.text, "nonce-c")
    await harness.control.release(second.turnId, "first-chunk")
    await harness.control.release(second.turnId, "second-chunk")
    await harness.control.release(second.turnId, "complete")
    const secondEnd = await harness.control.waitFor("turn_ended", second.turnId)
    assert.equal(secondEnd.type, "turn_ended")
    assert.equal(secondEnd.stopReason, "end_turn")
    await harness.control.assertPromptCount(2)
    assert.equal(harness.child.pid, ready.pid)
  } finally {
    await harness.stop()
  }
})

test("session/load ומתודה לא מוכרת נענות ואינן נתלות", async () => {
  const harness = startAgent()
  try {
    await openSession(harness)
    harness.send({ jsonrpc: "2.0", id: 8, method: "session/load", params: { sessionId: "loaded-1" } })
    harness.send({ jsonrpc: "2.0", id: 9, method: "session/set_mode", params: {} })
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const load = harness.stdout.find((line) => line.id === 8)
      const unknown = harness.stdout.find((line) => line.id === 9)
      if (load && unknown) {
        assert.deepEqual(load.result, {})
        assert.equal(unknown.error.code, -32601)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    assert.fail("לא התקבלה תשובה ל-load או למתודה לא מוכרת")
  } finally {
    await harness.stop()
  }
})

test("prompt ו-cancel בלי sessionId תקין נדחים ואינם נפתחים", async () => {
  const harness = startAgent()
  try {
    const ready = await openSession(harness)
    const sessionId = `conv-${ready.runId}`
    harness.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { prompt: [{ type: "text", text: "missing" }] },
    })
    harness.send({
      jsonrpc: "2.0",
      id: 4,
      method: "session/prompt",
      params: { sessionId: "other-session", prompt: [{ type: "text", text: "wrong" }] },
    })
    harness.send({
      jsonrpc: "2.0",
      id: 5,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "kept" }] },
    })
    const prompt = await harness.control.waitFor("prompt_received")
    assert.equal(prompt.type, "prompt_received")
    assert.equal(prompt.text, "kept")
    harness.send({ jsonrpc: "2.0", id: 6, method: "session/cancel", params: {} })
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      const missing = harness.stdout.find((line) => line.id === 3)
      const wrong = harness.stdout.find((line) => line.id === 4)
      const ignored = harness.stdout.find((line) => line.id === 6)
      if (missing && wrong && ignored) {
        assert.equal(missing.error.code, -32602)
        assert.equal(wrong.error.code, -32602)
        assert.equal(ignored.error.code, -32602)
        assert.equal(harness.control.seen("cancel_received", prompt.turnId), false)
        assert.equal(harness.control.seen("turn_ended", prompt.turnId), false)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    assert.fail("לא התקבלה דחיית sessionId")
  } finally {
    await harness.stop()
  }
})

test("CLI_SPECS_JSON מפעיל את התהליך ומקבל ready עם מזהה ה-fixture", async () => {
  const harness = startAgent()
  try {
    assert.deepEqual(harness.spec.cursor.args.slice(1), ["--control", harness.dir])
    const ready = await harness.control.waitFor("ready")
    assert.equal(ready.type, "ready")
    assert.equal(ready.fixtureId, "conversation-agent")
    assert.equal(ready.pid, harness.child.pid)
    assert.equal(typeof ready.runId, "string")
  } finally {
    await harness.stop()
  }
})

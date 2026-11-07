import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import test from "node:test"

import { startApp } from "./app.ts"
import { createConversationControl } from "./conversation-control.ts"
import { releaseConversation } from "./conversation-release.ts"

const here = fileURLToPath(new URL(".", import.meta.url))
const agentPath = resolve(here, "agents/conversation-agent.mjs")
const guardPath = resolve(here, "network-guard.mjs")

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("כשל בסגירת context או tracing אינו מונע את שאר הניקוי", async () => {
  const controlDir = mkdtempSync(join(tmpdir(), "dc-e2e-conv-"))
  const order = []
  const errors = await releaseConversation({
    controlDir,
    stopTracing: async () => {
      order.push("trace")
      throw new Error("trace broke")
    },
    context: {
      close: async () => {
        order.push("context")
        throw new Error("context broke")
      },
    },
    app: {
      baseURL: "http://127.0.0.1:9",
      external: true,
      noteAgent: () => {},
      dispose: async () => {
        order.push("app")
      },
    },
    control: {
      dispose: async () => {
        order.push("control")
      },
    },
  })
  assert.deepEqual(order, ["trace", "context", "app", "control"])
  assert.equal(errors.some((line) => line.includes("trace broke")), true)
  assert.equal(errors.some((line) => line.includes("context broke")), true)
  assert.equal(existsSync(controlDir), false)
})

test("כשל אחרי startApp ולפני context מנקה תהליך, יחידה ותיקייה", async () => {
  const controlDir = mkdtempSync(join(tmpdir(), "dc-e2e-conv-"))
  const control = createConversationControl(controlDir)
  const app = await startApp({
    allowExternal: false,
    preload: [guardPath],
    cliSpecs: { cursor: { bin: process.execPath, args: [agentPath, "--control", controlDir] } },
  })
  const root = app.owned?.root
  const pid = app.owned?.pid
  assert.equal(typeof root, "string")
  assert.equal(typeof pid, "number")
  assert.equal(alive(pid), true)
  let agentId = ""
  try {
    const res = await fetch(`${app.baseURL}/api/agents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cliKind: "cursor", cwd: process.cwd() }),
    })
    const body = await res.json()
    assert.equal(res.status, 201, JSON.stringify(body))
    agentId = body.agentId
    app.noteAgent(agentId)
    const unit = `dc-agent-${agentId}.service`
    const deadline = Date.now() + 20_000
    let becameActive = false
    while (Date.now() < deadline) {
      const state = spawnSync("systemctl", ["--user", "is-active", unit], { encoding: "utf8" })
      if ((state.stdout ?? "").trim() === "active") {
        becameActive = true
        break
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 200))
    }
    assert.equal(becameActive, true, "היחידה לא עלתה לפני הזרקת הכשל")
  } catch (err) {
    const errors = await releaseConversation({ app, control, controlDir })
    throw new Error(`${err instanceof Error ? err.message : String(err)}\n${errors.join("\n")}`)
  }
  const errors = await releaseConversation({ app, control, controlDir })
  assert.deepEqual(errors, [])
  assert.equal(existsSync(root), false)
  assert.equal(existsSync(controlDir), false)
  assert.equal(alive(pid), false)
  const after = spawnSync("systemctl", ["--user", "is-active", `dc-agent-${agentId}.service`], {
    encoding: "utf8",
  })
  assert.notEqual((after.stdout ?? "").trim(), "active")
})

import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import assert from "node:assert/strict"
import test from "node:test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  agentIdsForCleanup,
  buildBackendEnv,
  closeOwnedAgents,
  closeOwnedDeployment,
  createRunLayout,
  disposeOwned,
  externalBaseDecision,
  isReservedCdpPort,
  readDeploymentAgentIds,
  removeRunLayout,
  stopChildProcess,
  watchChild,
} from "./isolation.ts"

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..")

test("שתי הרצות מקבלות deployment, history ו-store נפרדים", () => {
  const a = createRunLayout(repoRoot)
  const b = createRunLayout(repoRoot)
  try {
    assert.notEqual(a.deploymentDir, b.deploymentDir)
    assert.notEqual(a.historyDbFile, b.historyDbFile)
    assert.notEqual(a.agentsStoreFile, b.agentsStoreFile)
    assert.equal(readFileSync(a.secretsFile, "utf8").trim(), "{}")
    assert.equal(readFileSync(a.cliSpecsFile, "utf8").trim(), "{}")
    assert.equal(a.feStaticDir, resolve(repoRoot, "packages/frontend/build"))
  } finally {
    removeRunLayout(a.root)
    removeRunLayout(b.root)
  }
})

test("הסביבה מנטרלת ירושה של deployment, סודות וקובץ specs", () => {
  const layout = createRunLayout(repoRoot)
  try {
    const env = buildBackendEnv({
      inherit: {
        PATH: "/usr/bin",
        HOME: "/home/user",
        XDG_RUNTIME_DIR: "/run/user/1000",
        ELEVENLABS_API_KEY: "do-not-keep",
        GEMINI_API_KEY: "do-not-keep",
        HTTPS_PROXY: "http://127.0.0.1:9",
        ANTHROPIC_API_KEY: "do-not-keep",
        DC_DEPLOYMENT: "edge",
        DC_DEPLOYMENT_DIR: "/tmp/edge-deployment",
        HISTORY_DB_FILE: "/tmp/edge-history.sqlite",
        AGENTS_STORE_FILE: "/tmp/other-agents.json",
        FE_STATIC_DIR: "/tmp/other-fe",
        CLI_SPECS_FILE: "/home/user/.config/drive-coding/cli-specs.jsonc",
        CLI_SPECS_JSON: "{\"cursor\":{\"bin\":\"real-cursor\"}}",
      },
      layout,
      port: 4371,
      cliSpecsJson: "{\"cursor\":{\"bin\":\"/usr/bin/node\"}}",
    })
    assert.equal(env.PATH, "/usr/bin")
    assert.equal(env.DC_DEPLOYMENT, layout.deploymentName)
    assert.equal(env.DC_DEPLOYMENT_DIR, layout.deploymentDir)
    assert.equal(env.HISTORY_DB_FILE, layout.historyDbFile)
    assert.equal(env.AGENTS_STORE_FILE, layout.agentsStoreFile)
    assert.equal(env.FE_STATIC_DIR, layout.feStaticDir)
    assert.equal(env.CLI_SPECS_FILE, layout.cliSpecsFile)
    assert.equal(env.CLI_SPECS_JSON, "{\"cursor\":{\"bin\":\"/usr/bin/node\"}}")
    assert.equal(env.AGENT_SIDECAR, "cursor")
    assert.equal(env.PORT, "4371")
    for (const key of ["ELEVENLABS_API_KEY", "GEMINI_API_KEY", "HTTPS_PROXY", "ANTHROPIC_API_KEY"]) {
      assert.equal(env[key], undefined)
    }
    assert.equal(JSON.stringify(env).includes("do-not-keep"), false)
    assert.equal(env.E2E_NET_GUARD_LOG, undefined)
  } finally {
    removeRunLayout(layout.root)
  }
})

test("נתיב ה-guard נקבע על ידי ההרצה ואינו נורש מהסביבה", () => {
  const layout = createRunLayout(repoRoot)
  try {
    const inherited = "/tmp/not-this-run.jsonl"
    const without = buildBackendEnv({
      inherit: { PATH: "/usr/bin", E2E_NET_GUARD_LOG: inherited },
      layout,
      port: 4372,
    })
    assert.equal(without.E2E_NET_GUARD_LOG, undefined)
    const withLog = buildBackendEnv({
      inherit: { PATH: "/usr/bin", E2E_NET_GUARD_LOG: inherited },
      layout,
      port: 4372,
      guardLog: layout.guardLog,
    })
    assert.equal(withLog.E2E_NET_GUARD_LOG, layout.guardLog)
    assert.equal(withLog.E2E_NET_GUARD_LOG === inherited, false)
  } finally {
    removeRunLayout(layout.root)
  }
})

test("E2E_BASE_URL נדחה כשהחליפה דורשת שרת בבעלותה", () => {
  assert.deepEqual(externalBaseDecision(undefined, undefined), { mode: "owned" })
  assert.deepEqual(externalBaseDecision("http://127.0.0.1:4000", undefined), { mode: "external" })
  assert.deepEqual(externalBaseDecision("http://127.0.0.1:4000", false), { mode: "refuse" })
})

test("טווח CDP 9222–9299 חסום כולו", () => {
  assert.equal(isReservedCdpPort(9222), true)
  assert.equal(isReservedCdpPort(9250), true)
  assert.equal(isReservedCdpPort(9299), true)
  assert.equal(isReservedCdpPort(9300), false)
  assert.equal(isReservedCdpPort(9333), false)
  assert.equal(isReservedCdpPort(4000), false)
})

test("כשל סגירת סוכן עדיין עוצר את התהליך ומכשיל", async () => {
  /** @type {string[]} */
  const order = []
  await assert.rejects(
    () =>
      disposeOwned({
        closeAgents: async () => {
          order.push("close")
          throw new Error("delete failed")
        },
        stopProcess: async () => {
          order.push("stop")
        },
        removeDirs: () => {
          order.push("dirs")
        },
      }),
    /delete failed/,
  )
  assert.deepEqual(order, ["close", "stop", "dirs"])
})

test("ניקוי מוצלח רץ בסדר סוכנים, תהליך, תיקיות", async () => {
  /** @type {string[]} */
  const order = []
  await disposeOwned({
    closeAgents: async () => {
      order.push("close")
    },
    stopProcess: async () => {
      order.push("stop")
    },
    removeDirs: () => {
      order.push("dirs")
    },
  })
  assert.deepEqual(order, ["close", "stop", "dirs"])
})

test("DELETE נשלח רק למזהים שנמסרו, לפני שהקריאה חוזרת", async () => {
  /** @type {string[]} */
  const deleted = []
  const server = createServer((req, res) => {
    deleted.push(`${req.method} ${req.url}`)
    res.writeHead(req.url === "/api/agents/missing" ? 404 : 204)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)))
  const address = server.address()
  assert.ok(address && typeof address === "object")
  try {
    await closeOwnedAgents(`http://127.0.0.1:${address.port}`, ["owned-1"], async (url, init) => {
      const res = await fetch(url, init)
      return res
    })
    assert.deepEqual(deleted, ["DELETE /api/agents/owned-1"])
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve(undefined))))
  }
})

test("ניקוי של שרת בבעלותנו כולל סוכן מה-deployment גם בלי רישום מגוף התשובה", async () => {
  const layout = createRunLayout(repoRoot)
  writeFileSync(
    layout.agentsStoreFile,
    JSON.stringify({ version: 1, agents: [{ id: "from-store" }, { id: "bad id" }] }),
  )
  /** @type {string[]} */
  const hits = []
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`)
    if (req.method === "GET" && req.url === "/api/agents") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ agents: [{ id: "from-http" }] }))
      return
    }
    res.writeHead(204)
    res.end()
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)))
  const address = server.address()
  assert.ok(address && typeof address === "object")
  try {
    assert.deepEqual(readDeploymentAgentIds(layout.agentsStoreFile), ["from-store"])
    assert.deepEqual(
      agentIdsForCleanup({ external: true, noted: ["noted"], deploymentIds: ["from-store"] }),
      ["noted"],
    )
    await closeOwnedDeployment(`http://127.0.0.1:${address.port}`, layout.agentsStoreFile, ["noted"])
    assert.deepEqual(hits.filter((line) => line.startsWith("DELETE")).sort(), [
      "DELETE /api/agents/from-http",
      "DELETE /api/agents/from-store",
      "DELETE /api/agents/noted",
    ])
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve(undefined))))
    removeRunLayout(layout.root)
  }
})

test("שגיאת spawn נשמרת ואינה נזרקת בלי מאזין", async () => {
  const child = spawn("/no/such/e2e-bin-0afbf8f2", [], { stdio: "ignore" })
  const watch = watchChild(child)
  const deadline = Date.now() + 2000
  while (!watch.spawnError() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.match(watch.spawnError()?.message ?? "", /ENOENT|no such file/i)
  assert.equal(watch.exited(), true)
  await stopChildProcess(child, watch.exited)
})

test("תהליך שההרצה יצרה נעצר לפי pid", async () => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" })
  const pid = child.pid
  assert.ok(pid)
  let exited = false
  child.once("exit", () => {
    exited = true
  })
  try {
    await stopChildProcess(child, () => exited)
    assert.equal(exited, true)
    assert.equal(existsSync(`/proc/${pid}`), false)
  } finally {
    if (!exited) child.kill("SIGKILL")
  }
})

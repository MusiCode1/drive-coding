import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { setTimeout } from "node:timers/promises"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

const [composeFile, project] = process.argv.slice(2)
assert(composeFile && project)
const compose = (...args) =>
  execFileSync("docker", ["compose", "-p", project, "-f", composeFile, ...args], {
    encoding: "utf8",
    timeout: 30_000,
  }).trim()
const agents = (...args) => compose("exec", "-T", "dc-split-agents", ...args)
const be = (...args) => compose("exec", "-T", "dc-split-be", ...args)
const unit = (id) => `dc-agent@${id}.service`
const invocation = (id) => agents("systemctl", "show", "-p", "InvocationID", "--value", unit(id))
const socket = (name, request) => be(
  "/opt/drive-coding/.runtime/bin/bun", "-e",
  'const [p,msg]=process.argv.slice(1); const c=await Bun.connect({unix:p,socket:{open(s){s.write(msg+"\\n")},data(s,d){process.stdout.write(d);s.end()},error(){process.exit(1)}}});',
  name, JSON.stringify(request),
)
const control = (request) => JSON.parse(socket("/shared/control/launcher.sock", request))

async function eventually(label, check) {
  let error
  for (let i = 0; i < 45; i++) {
    try {
      return await check()
    } catch (caught) {
      error = caught
      await setTimeout(500)
    }
  }
  throw new Error(label, { cause: error })
}

function base() {
  return `http://${compose("port", "dc-split-be", "18400")}`
}

async function waitForBe() {
  await eventually("BE health", async () => assert((await fetch(`${base()}/api/health`)).ok))
}

async function mcp(name, args) {
  const client = new Client({ name: "split-acceptance", version: "1" })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base()}/api/mcp`)))
  try {
    const result = await client.callTool({ name, arguments: args })
    assert(!result.isError, result.content[0]?.text)
    return JSON.parse(result.content[0].text)
  } finally {
    await client.close()
  }
}

async function open() {
  const { agent, sessionId } = await mcp("session_open", {
    cli: "cursor",
    cwd: "/tmp",
    env: { SPLIT_ACCEPTANCE_SENTINEL: "synthetic-split-sentinel" },
  })
  assert(agent && sessionId)
  const proof = JSON.parse(agents("cat", `/shared/acp/${agent}.fixture.json`))
  assert.deepEqual(proof, { home: "/home/dc", uid: 1000, mcp: true, sentinel: true })
  assert.equal(be("stat", "-c", "%a", `/shared/acp/${agent}.sock`), "660")
  return { agent, sessionId }
}

await waitForBe()
await eventually("launcher control socket", () => assert(control({ op: "ping" }).ok))
assert.equal(be("id", "-u"), "1002")
assert.equal(agents("systemctl", "show", "-p", "User", "--value", "dc-launcher"), "dc-launcher")
assert.equal(control({ op: "launch", shell: "synthetic" }).ok, false)
const missing = randomUUID()
assert.equal(control({ op: "launch", agentId: missing, cliKind: "cursor", cwd: "/tmp", intent: "attachOnly" }).outcome, "gone")

const first = await open()
const second = await open()
assert.notEqual(first.agent, second.agent)
const firstInvocation = invocation(first.agent)
const secondInvocation = invocation(second.agent)
assert.match(firstInvocation, /^[0-9a-f]{32}$/)
assert.match(secondInvocation, /^[0-9a-f]{32}$/)
assert.equal(control({ op: "launch", agentId: first.agent, cliKind: "cursor", cwd: "/tmp" }).outcome, "attached")
assert.equal(invocation(first.agent), firstInvocation)

for (const user of ["dc", "dc-be"]) {
  const check = 'const p=process.argv[1]; try { const c=await Bun.connect({unix:p,socket:{data(){}}}); c.end(); process.exit(2) } catch(e) { if(e.code!=="EACCES") throw e }'
  agents("runuser", "-u", user, "--", "/opt/drive-coding/.runtime/bin/bun", "-e", check, "/run/dc-agent-helper/ctl.sock")
}
agents("runuser", "-u", "dc", "--", "/opt/drive-coding/.runtime/bin/bun", "-e",
  'try { const c=await Bun.connect({unix:"/shared/control/launcher.sock",socket:{data(){}}}); c.end(); process.exit(2) } catch(e) { if(e.code!=="EACCES") throw e }')
assert.equal(agents("systemctl", "show", "-p", "Environment", "--value", unit(first.agent)).includes("synthetic-split-sentinel"), false)
const pid = agents("systemctl", "show", "-p", "MainPID", "--value", unit(first.agent))
assert.equal(agents("cat", `/proc/${pid}/cmdline`).includes("synthetic-split-sentinel"), false)
assert.equal(agents("journalctl", "-u", unit(first.agent), "--no-pager").includes("synthetic-split-sentinel"), false)

compose("restart", "dc-split-be")
await waitForBe()
await eventually("first agent restored with its session", async () => {
  const state = await mcp("session_state", { agent: first.agent })
  assert.equal(state.sessionId, first.sessionId)
})
assert.equal(invocation(first.agent), firstInvocation)
agents("systemctl", "restart", "dc-launcher")
await eventually("launcher reloaded ownership", () => {
  assert.equal(control({ op: "launch", agentId: first.agent, cliKind: "cursor", cwd: "/tmp", intent: "attachOnly" }).outcome, "attached")
})
assert.equal(invocation(first.agent), firstInvocation)
assert.equal(invocation(second.agent), secondInvocation)

const deleted = await fetch(`${base()}/api/agents/${first.agent}`, { method: "DELETE" })
assert.equal(deleted.status, 204)
assert.equal(agents("systemctl", "show", "-p", "ActiveState", "--value", unit(first.agent)), "inactive")
assert.equal(invocation(second.agent), secondInvocation)
const secondState = await mcp("session_state", { agent: second.agent })
assert.equal(secondState.sessionId, second.sessionId)

agents("systemctl", "stop", "dc-launcher")
await assert.rejects(() => open(), /remote launch failed|launcher/)
assert.equal(invocation(second.agent), secondInvocation)
console.log("Split Docker acceptance passed: real ACP sessions, MCP callback, permissions, restart, DELETE and explicit remote failure.")

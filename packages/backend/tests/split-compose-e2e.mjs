import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { get } from "node:http"
import { setTimeout } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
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
const active = (id) => agents("systemctl", "show", "-p", "ActiveState", "--value", unit(id))
const socket = (name, request) =>
  be(
    "/opt/drive-coding/.runtime/bin/bun",
    "-e",
    'const [p,msg]=process.argv.slice(1); const c=await Bun.connect({unix:p,socket:{open(s){s.write(msg+"\\n")},data(s,d){process.stdout.write(d);s.end()},error(){process.exit(1)}}});',
    name,
    JSON.stringify(request),
  )
const control = (request) => JSON.parse(socket("/shared/control/launcher.sock", request))
const helperEval = `
const msg=process.argv[1];
await Bun.connect({unix:"/run/dc-agent-helper/ctl.sock",socket:{
  open(s){s.write(msg+"\\n")},
  data(s,d){process.stdout.write(d);s.end()},
  error(){process.exit(1)}
}});`
async function helper(request) {
  const { stdout } = await promisify(execFile)(
    "docker",
    [
      "compose",
      "-p",
      project,
      "-f",
      composeFile,
      "exec",
      "-T",
      "dc-split-agents",
      "/usr/sbin/runuser",
      "-u",
      "dc-launcher",
      "--",
      "/opt/drive-coding/.runtime/bin/bun",
      "-e",
      helperEval,
      JSON.stringify(request),
    ],
    { encoding: "utf8", timeout: 30_000 },
  )
  return JSON.parse(stdout)
}

function holdHelperLock(agentId) {
  return promisify(execFile)(
    "docker",
    [
      "compose",
      "-p",
      project,
      "-f",
      composeFile,
      "exec",
      "-T",
      "dc-split-agents",
      "flock",
      "-x",
      `/run/dc-agent-helper/locks/${agentId}.lock`,
      "/bin/sh",
      "-ec",
      "touch /run/dc-agent-helper/acceptance-lock-held; sleep 4",
    ],
    { timeout: 10_000 },
  )
}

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

const projectRoot = "/srv/dc-projects"
const selectedProject = `${projectRoot}/acceptance-project`

async function open() {
  const { agent, sessionId } = await mcp("session_open", {
    cli: "cursor",
    cwd: selectedProject,
    env: { SPLIT_ACCEPTANCE_SENTINEL: "synthetic-split-sentinel" },
  })
  assert(agent && sessionId)
  const proof = JSON.parse(agents("cat", `/shared/acp/${agent}.fixture.json`))
  const { processFixture, ...environmentProof } = proof
  assert.deepEqual(environmentProof, {
    home: "/home/dc",
    uid: 1000,
    mcp: true,
    sentinel: true,
    controlIsolated: true,
  })
  assert(Number.isSafeInteger(processFixture?.grandchildPid))
  assert.equal(be("stat", "-c", "%a", `/shared/acp/${agent}.sock`), "660")
  return { agent, sessionId }
}

function browseProject(path) {
  return fetch(`${base()}/api/fs/browse?${new URLSearchParams({ path })}`)
}

function projectFileUrl(path) {
  const uri = pathToFileURL(path).href
  return `${base()}/api/fs/file?${new URLSearchParams({ uri })}`
}

function readProjectFile(path, headers) {
  return fetch(projectFileUrl(path), { headers })
}

function holdProjectRange(path) {
  return new Promise((resolve, reject) => {
    const request = get(projectFileUrl(path), { agent: false, headers: { Range: "bytes=0-" } })
    request.on("error", reject)
    request.once("response", (response) => {
      response.on("error", reject)
      response.pause()
      resolve(response)
    })
    request.setTimeout(5_000, () => request.destroy(new Error("Range response timed out")))
  })
}

await waitForBe()
await eventually("launcher control socket", () => assert(control({ op: "ping" }).ok))
const options = await fetch(`${base()}/api/options`)
assert(options.ok)
assert.deepEqual((await options.json()).projectRoots, [projectRoot])
assert.equal(be("/bin/sh", "-c", 'test ! -e "$1" && echo absent', "--", projectRoot), "absent")
agents("install", "-d", "-o", "dc", "-g", "dc-projects", "-m", "2750", selectedProject)
await eventually("project browse before open", async () => {
  const response = await browseProject(projectRoot)
  assert.equal(response.status, 200)
  const listing = await response.json()
  assert.equal(listing.path, projectRoot)
  assert(listing.entries.some((entry) => entry.name === "acceptance-project" && entry.isDir))
})
assert.equal((await browseProject("/etc")).status, 403)
assert.equal(be("id", "-u"), "1002")
assert.equal(agents("systemctl", "show", "-p", "User", "--value", "dc-launcher"), "dc-launcher")
assert.equal(control({ op: "launch", shell: "synthetic" }).ok, false)
const missing = randomUUID()
assert.equal(
  control({
    op: "launch",
    agentId: missing,
    cliKind: "cursor",
    cwd: selectedProject,
    intent: "attachOnly",
  }).outcome,
  "gone",
)

const first = await open()
const second = await open()
assert.notEqual(first.agent, second.agent)
await mcp("session_send", { agent: first.agent, prompt: "Create the split acceptance files" })
const created = `${selectedProject}/fixture % #`
const markdown = `${created}/100%.md`
const wav = `${created}/sample.wav`
assert.equal(
  agents("/bin/sh", "-c", 'test -d "$1" && test -f "$2" && echo created', "--", created, markdown),
  "created",
)
assert.equal(
  be("/bin/sh", "-c", 'test ! -e "$1" && echo no-project-mount', "--", markdown),
  "no-project-mount",
)
const beRoot = (...args) => compose("exec", "-T", "--user", "0", "dc-split-be", ...args)
beRoot("mkdir", "-p", created)
beRoot("/bin/sh", "-c", 'printf "local decoy" > "$1"', "--", markdown)
const listed = await browseProject(created)
assert.equal(listed.status, 200)
assert((await listed.json()).entries.some((entry) => entry.name === "100%.md"))
const textFile = await readProjectFile(markdown)
assert.equal(textFile.status, 200)
assert.match(await textFile.text(), /Split project fixture/)
beRoot("rm", "-f", "--", markdown)
const image = await readProjectFile(`${created}/sample.png`)
assert.equal(image.status, 200)
assert.equal(
  Buffer.from(await image.arrayBuffer())
    .subarray(1, 4)
    .toString("ascii"),
  "PNG",
)
const audio = await readProjectFile(wav, { Range: "bytes=44-107" })
assert.equal(audio.status, 206)
assert.equal(audio.headers.get("Content-Range"), "bytes 44-107/64044")
assert.equal((await audio.arrayBuffer()).byteLength, 64)
const suffix = await readProjectFile(wav, { Range: "bytes=-64" })
assert.equal(suffix.status, 416)
await suffix.body?.cancel()
assert.equal((await readProjectFile(`${created}/missing.md`)).status, 404)
agents("mkfifo", `${created}/special.md`)
assert.equal((await readProjectFile(`${created}/special.md`)).status, 415)
assert.equal(
  (await (await browseProject(created)).json()).entries.some(
    (entry) => entry.name === "special.md",
  ),
  false,
)
agents("chmod", "0600", markdown)
assert.equal((await readProjectFile(markdown)).status, 403)
agents("chmod", "0640", markdown)
const outsideFixture = "/tmp/drive-coding-outside-project.md"
agents("/bin/sh", "-c", 'echo synthetic-outside > "$1"; chmod 0644 "$1"', "--", outsideFixture)
agents("ln", "-s", outsideFixture, `${created}/outside.md`)
assert.equal((await readProjectFile(`${created}/outside.md`)).status, 403)
assert.equal(
  agents(
    "/bin/sh",
    "-c",
    'test -x /usr/sbin/runuser || exit 2; /usr/sbin/runuser -u dc-files -- id >/dev/null || exit 3; if /usr/sbin/runuser -u dc-files -- touch "$1"; then exit 4; fi; echo denied',
    "--",
    `${created}/not-written`,
  ),
  "denied",
)
assert.equal(agents("stat", "-c", "%a:%G", markdown), "640:dc-projects")
assert.equal(agents("stat", "-c", "%a:%G", created), "2750:dc-projects")
const backendBoot = be("cat", "/proc/1/stat").split(") ")[1].split(" ")[19]
agents("systemctl", "stop", "dc-files.service")
assert.equal((await readProjectFile(markdown)).status, 503)
assert.equal((await readProjectFile(wav, { Range: "bytes=44-107" })).status, 503)
assert.equal((await browseProject(created)).status, 503)
assert.equal(control({ op: "ping" }).ok, true)
const whileFilesDown = await open()
assert.notEqual(whileFilesDown.agent, first.agent)
const deletedWhileFilesDown = await fetch(`${base()}/api/agents/${whileFilesDown.agent}`, {
  method: "DELETE",
})
assert.equal(deletedWhileFilesDown.status, 204)
agents("systemctl", "start", "dc-files.service")
await eventually("file service recovery", async () => {
  const response = await readProjectFile(markdown)
  assert.equal(response.status, 200)
  await response.body?.cancel()
})
assert.equal(be("cat", "/proc/1/stat").split(") ")[1].split(" ")[19], backendBoot)
async function checkRangeBackpressure() {
  const large = `${created}/range-budget.wav`
  agents("truncate", "-s", "268435456", large)
  agents("chown", "dc:dc-projects", large)
  agents("chmod", "0640", large)

  const filesPid = agents("systemctl", "show", "-p", "MainPID", "--value", "dc-files.service")
  assert.match(filesPid, /^[1-9][0-9]*$/)
  const rss = (exec, pid) => {
    const status = exec("cat", `/proc/${pid}/status`)
    const value = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)?.[1]
    assert(value, `VmRSS missing for ${pid}`)
    return Number(value)
  }
  const usage = () => [rss(be, "1"), rss(agents, filesPid)]
  const fdCount = () =>
    Number(
      agents(
        "/bin/sh",
        "-c",
        'find "$1" -mindepth 1 -maxdepth 1 | wc -l',
        "--",
        `/proc/${filesPid}/fd`,
      ),
    )

  const warm = await readProjectFile(large, { Range: "bytes=0-63" })
  assert.equal(warm.status, 206)
  await warm.arrayBuffer()
  const initialDescriptors = fdCount()
  for (const [count, limitKiB] of [
    [1, 24 * 1024],
    [8, 48 * 1024],
  ]) {
    const initialUsage = usage()
    const replies = []
    try {
      for (let i = 0; i < count; i++) {
        const response = await holdProjectRange(large)
        assert.equal(response.statusCode, 206)
        assert.equal(response.headers["content-length"], "268435456")
        replies.push(response)
      }
      if (count === 8) {
        const busy = await readProjectFile(large, { Range: "bytes=0-63" })
        assert.equal(busy.status, 503)
        await busy.body?.cancel()
      }
      for (let i = 0; i < 3; i++) {
        await setTimeout(250)
        const sampled = usage()
        for (let j = 0; j < sampled.length; j++) {
          const delta = sampled[j] - initialUsage[j]
          assert(
            delta <= limitKiB,
            `range RSS budget exceeded: process ${j}, ${count} streams, ${delta} KiB`,
          )
        }
      }
    } finally {
      for (const response of replies) response.destroy()
    }
    await eventually("file descriptors released after cancellation", async () => {
      assert(fdCount() <= initialDescriptors)
    })
    const recovered = await readProjectFile(large, { Range: "bytes=0-63" })
    assert.equal(recovered.status, 206)
    await recovered.arrayBuffer()
  }
}

await checkRangeBackpressure()
agents("systemctl", "stop", "dc-launcher")
try {
  const fileWithoutLauncher = await readProjectFile(markdown)
  assert.equal(fileWithoutLauncher.status, 200)
  assert.match(await fileWithoutLauncher.text(), /Split project fixture/)
} finally {
  agents("systemctl", "start", "dc-launcher")
}
await eventually("launcher recovered independently of the files service", () =>
  assert.equal(control({ op: "ping" }).ok, true),
)
assert.equal(be("cat", "/proc/1/stat").split(") ")[1].split(" ")[19], backendBoot)
const firstInvocation = invocation(first.agent)
const secondInvocation = invocation(second.agent)
assert.match(firstInvocation, /^[0-9a-f]{32}$/)
assert.match(secondInvocation, /^[0-9a-f]{32}$/)
assert.equal((await helper({ action: "start", agentId: first.agent })).ok, false)
assert.equal(
  (await helper({ action: "stop", agentId: first.agent, invocationId: "0".repeat(32) })).ok,
  false,
)
assert.equal((await helper({ action: "start", agentId: first.agent, extra: true })).ok, false)
assert.equal(invocation(first.agent), firstInvocation)
assert.match(
  agents(
    "/opt/drive-coding/.runtime/bin/bun",
    "/opt/drive-coding/packages/agent-runtime/src/host/bin/dc-agent-helper.ts",
    "0-unknown",
  ),
  /invalid instance/,
)
assert.equal(
  control({ op: "launch", agentId: first.agent, cliKind: "cursor", cwd: selectedProject }).outcome,
  "attached",
)
assert.equal(invocation(first.agent), firstInvocation)

const deniedConnection = `
import { createConnection } from "node:net";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import assert from "node:assert/strict";
const error = await access(process.argv[1], constants.W_OK).then(() => null, (error) => error.code);
assert.equal(error, "EACCES");
const socket = createConnection(process.argv[1]);
socket.once("connect", () => { socket.destroy(); process.exit(2) });
socket.once("error", () => { socket.destroy() });
`
for (const user of ["dc", "dc-be"]) {
  agents(
    "/usr/sbin/runuser",
    "-u",
    user,
    "--",
    "/opt/drive-coding/.runtime/bin/bun",
    "-e",
    deniedConnection,
    "/run/dc-agent-helper/ctl.sock",
  )
}
agents(
  "/usr/sbin/runuser",
  "-u",
  "dc",
  "--",
  "/opt/drive-coding/.runtime/bin/bun",
  "-e",
  deniedConnection,
  "/shared/control/launcher.sock",
)
assert.throws(
  () => agents("/usr/sbin/runuser", "-u", "dc", "--", "systemctl", "stop", unit(first.agent)),
  (error) => /denied|authentication required/i.test(String(error.stderr)),
)
agents(
  "/usr/sbin/runuser",
  "-u",
  "dc",
  "--",
  "/opt/drive-coding/.runtime/bin/bun",
  "-e",
  "await Bun.write(`/shared/acp/${process.argv[1]}.meta.json`, JSON.stringify({pid:1,unit:process.argv[2]}));",
  missing,
  unit(second.agent),
)
assert.equal(control({ op: "stop", agentId: missing }).ok, false)
assert.equal(invocation(second.agent), secondInvocation)
assert.equal(
  agents("systemctl", "show", "-p", "Environment", "--value", unit(first.agent)).includes(
    "synthetic-split-sentinel",
  ),
  false,
)
const pid = agents("systemctl", "show", "-p", "MainPID", "--value", unit(first.agent))
assert.equal(agents("cat", `/proc/${pid}/cmdline`).includes("synthetic-split-sentinel"), false)
assert.equal(
  agents("journalctl", "-u", unit(first.agent), "--no-pager").includes("synthetic-split-sentinel"),
  false,
)

compose("restart", "dc-split-be")
await waitForBe()
await eventually("first agent restored with its session", async () => {
  const events = await fetch(`${base()}/api/agents/${first.agent}/events`, {
    signal: AbortSignal.timeout(5_000),
  })
  assert(events.ok)
  await events.body?.cancel()
  const state = await mcp("session_state", { agent: first.agent })
  assert.equal(state.sessionId, first.sessionId)
})
assert.equal(invocation(first.agent), firstInvocation)
agents("systemctl", "restart", "dc-launcher")
await eventually("launcher reloaded ownership", () => {
  assert.equal(
    control({
      op: "launch",
      agentId: first.agent,
      cliKind: "cursor",
      cwd: selectedProject,
      intent: "attachOnly",
    }).outcome,
    "attached",
  )
})
assert.equal(invocation(first.agent), firstInvocation)
assert.equal(invocation(second.agent), secondInvocation)

const stray = agents(
  "/usr/sbin/runuser",
  "-u",
  "dc",
  "--",
  "sh",
  "-c",
  "nohup sleep 90 >/dev/null 2>&1 & echo $!",
)
const strayPid = Number(stray.trim())
assert(Number.isSafeInteger(strayPid) && strayPid > 0)
agents("test", "-e", `/proc/${strayPid}/stat`)

async function processMetrics() {
  const response = await fetch(`${base()}/api/diag/processes`, {
    signal: AbortSignal.timeout(5_000),
  })
  assert.equal(response.status, 200)
  return response.json()
}
const metricsBody = await processMetrics()
assert.equal(metricsBody.source, "split")
assert.equal(metricsBody.agents.length, 2)
assert(metricsBody.backend.rss.status === "ok" && metricsBody.backend.rss.value > 0)
for (const [session, invocationId] of [
  [first, firstInvocation],
  [second, secondInvocation],
]) {
  const metric = metricsBody.agents.find(({ agentId }) => agentId === session.agent)
  const proof = JSON.parse(agents("cat", `/shared/acp/${session.agent}.fixture.json`))
  const { cliPid, childPid, grandchildPid } = proof.processFixture
  assert.equal(metric?.providerStatus, "ok")
  assert.equal(metric.invocationId, invocationId)
  const byPid = new Map(metric.processes.map((row) => [row.pid, row]))
  assert.equal(byPid.get(childPid)?.ppid, cliPid)
  assert.equal(byPid.get(grandchildPid)?.ppid, childPid)
  const rssKb = Number(agents("awk", "/^VmRSS:/{print $2}", `/proc/${grandchildPid}/status`))
  assert(rssKb > 0)
  assert(Math.abs(byPid.get(grandchildPid).rss.value - rssKb * 1024) <= 4 * 1024 * 1024)
  assert(!byPid.has(strayPid), "live same-UID process outside the unit must be excluded")
}
await eventually("process CPU sampled on a second interval", async () => {
  const refreshed = await processMetrics()
  assert(refreshed.sampledAt > metricsBody.sampledAt)
  assert.equal(refreshed.backend.cpu.status, "ok")
  for (const agent of refreshed.agents) {
    assert.equal(agent.unitCpu.status, "ok")
    assert(agent.processes.some((row) => row.cpu.status === "ok" && row.cpu.value > 0))
  }
})

const processProof = JSON.parse(
  agents("cat", `/shared/acp/${first.agent}.fixture.json`),
).processFixture
assert(
  agents("cat", `/proc/${processProof.grandchildPid}/cgroup`).includes(`/${unit(first.agent)}`),
  "fixture must still belong to the first agent unit before sending TERM",
)
agents("/bin/sh", "-ec", 'kill -TERM "$1"', "--", String(processProof.grandchildPid))
await eventually("exited grandchild leaves the process snapshot", async () => {
  const snapshot = await processMetrics()
  const tree = snapshot.agents.find(({ agentId }) => agentId === first.agent)
  assert.equal(tree?.providerStatus, "ok")
  assert(tree.processes.some(({ pid }) => pid === processProof.childPid))
  assert(!tree.processes.some(({ pid }) => pid === processProof.grandchildPid))
  assert.equal(
    snapshot.agents.find(({ agentId }) => agentId === second.agent)?.invocationId,
    secondInvocation,
  )
})

const deleted = await fetch(`${base()}/api/agents/${first.agent}`, { method: "DELETE" })
assert.equal(deleted.status, 204)
assert.equal(active(first.agent), "inactive")
assert.equal(invocation(second.agent), secondInvocation)
const events = await fetch(`${base()}/api/agents/${second.agent}/events`, {
  signal: AbortSignal.timeout(5_000),
})
assert(events.ok)
await events.body?.cancel()
const secondState = await mcp("session_state", { agent: second.agent })
assert.equal(secondState.sessionId, second.sessionId)

agents("systemctl", "stop", "dc-launcher")
await assert.rejects(() => open(), /remote launch failed|launcher/)
assert.equal(invocation(second.agent), secondInvocation)
const withoutLauncher = await eventually(
  "fresh backend metrics while launcher is down",
  async () => {
    const snapshot = await processMetrics()
    assert.equal(snapshot.launcherAvailable, false)
    assert.equal(snapshot.backend.rss.status, "ok")
    assert(snapshot.backendSampledAt > metricsBody.backendSampledAt)
    assert.deepEqual(
      snapshot.agents.map((agent) => agent.agentId),
      [second.agent],
    )
    assert.equal(snapshot.agents[0].providerStatus, "unavailable")
    return snapshot
  },
)
agents("systemctl", "start", "dc-launcher")
await eventually("launcher control socket after recovery", () => assert(control({ op: "ping" }).ok))
await eventually("owned process metrics recover after launcher restart", async () => {
  const snapshot = await processMetrics()
  assert(snapshot.sampledAt > withoutLauncher.sampledAt)
  assert.equal(snapshot.launcherAvailable, true)
  assert.equal(snapshot.agents[0]?.providerStatus, "ok")
  assert.equal(snapshot.agents[0]?.invocationId, secondInvocation)
})
const heldLock = holdHelperLock(second.agent)
await eventually("systemd helper lock held", () => {
  agents("test", "-e", "/run/dc-agent-helper/acceptance-lock-held")
})
const requests = Promise.all([
  helper({ action: "start", agentId: second.agent }),
  helper({ action: "stop", agentId: second.agent, invocationId: secondInvocation }),
])
const premature = await Promise.race([requests.then(() => true), setTimeout(1000, false)])
assert.equal(premature, false, "concurrent helper calls must wait for the actual lock")
await heldLock
const concurrent = await requests
assert.equal(concurrent[0].ok, false)
assert.equal(concurrent[1].ok, true)
assert.equal(active(second.agent), "inactive")
assert.equal(
  (await fetch(`${base()}/api/agents/${second.agent}`, { method: "DELETE" })).status,
  204,
)
assert.equal(control({ op: "stop", agentId: second.agent }).ok, false)
console.log(
  "Split Docker acceptance passed: real ACP sessions, MCP callback, permissions, restart, DELETE and explicit remote failure.",
)

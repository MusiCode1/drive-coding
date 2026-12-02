import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { access, mkdir, writeFile } from "node:fs/promises"
import { createConnection } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { pathToFileURL } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

const sessionId = randomUUID()
const agentId = process.env.DRIVE_CODING_AGENT_ID
const PROCESS_FIXTURE =
  process.env.DC_PROCESS_FIXTURE === "1" || process.argv.includes("--process-fixture")

const loadScript = `
const memory = new Uint8Array(8 * 1024 * 1024).fill(37)
setInterval(() => {
  const deadline = performance.now() + 6
  while (performance.now() < deadline) memory[0]++
}, 60)
setTimeout(() => process.exit(0), 300_000)
`

async function startProcessFixture() {
  if (!PROCESS_FIXTURE) return undefined
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    const { spawn } = await import("node:child_process")
    const grandchild = spawn(process.execPath, ["-e", ${JSON.stringify(loadScript)}], {
      stdio: "ignore",
    })
    console.log(grandchild.pid)
    ${loadScript}
  `,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  )
  const output = createInterface({ input: child.stdout })
  try {
    for await (const line of output) {
      const grandchildPid = Number(line)
      assert(Number.isSafeInteger(grandchildPid) && grandchildPid > 0)
      return { cliPid: process.pid, childPid: child.pid, grandchildPid }
    }
    throw new Error("process fixture exited before reporting its grandchild")
  } finally {
    output.close()
    child.stdout.destroy()
  }
}
const processFixture = await startProcessFixture()
const lines = createInterface({ input: process.stdin })
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
let checkpoint = "ACP request"

function connectTo(unix) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(unix)
    socket.once("error", reject)
    socket.once("connect", () => {
      socket.destroy()
      resolve()
    })
  })
}

async function checkMcp(servers) {
  checkpoint = "injected MCP server"
  const server = servers.find(({ name }) => name === "drive-coding")
  assert(server)
  checkpoint = "child BE base URL"
  assert.equal(new URL(server.url).origin, process.env.DRIVE_CODING_BASE)
  assert.equal(process.env.DC_BASE, process.env.DRIVE_CODING_BASE)
  checkpoint = "scoped child environment"
  assert(process.env.DC_TOKEN)
  const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]))
  const client = new Client({ name: "split-acp-fixture", version: "1" })
  checkpoint = "MCP transport connection"
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers },
    }),
  )
  try {
    checkpoint = "MCP identity request"
    const response = await client.callTool({ name: "session_whoami", arguments: {} })
    checkpoint = "MCP identity tool result"
    assert(!response.isError)
    checkpoint = "MCP agent id"
    assert.equal(JSON.parse(response.content[0].text).agent, agentId)
    checkpoint = "session surface address"
    const surface = await client.callTool({ name: "session_surface", arguments: {} })
    assert(!surface.isError)
    assert(surface.content[0].text.includes(process.env.DRIVE_CODING_BASE))
    assert(!/https?:\/\/(?:localhost|127\.)/i.test(surface.content[0].text))
    checkpoint = "fixture proof file"
    assert.equal(process.env.HOME, "/home/dc")
    assert.equal(process.env.XDG_CONFIG_HOME, "/home/dc/.config")
    assert.equal(process.env.XDG_RUNTIME_DIR, "/run/dc-session")
    assert(process.env.PATH.split(":").includes("/home/dc/.local/bin"))
    for (const unix of ["/shared/control/launcher.sock", "/run/dc-agent-helper/ctl.sock"]) {
      const denied = await access(unix, constants.W_OK).then(
        () => "accessible",
        (error) => error.code,
      )
      checkpoint = `control path permissions (${unix}: ${denied}; groups ${process.getgroups()})`
      assert.equal(denied, "EACCES")
      const connected = await connectTo(unix).then(
        () => true,
        () => false,
      )
      checkpoint = `control socket connection (${unix})`
      assert.equal(connected, false)
    }
    await writeFile(
      `/shared/acp/${agentId}.fixture.json`,
      JSON.stringify({
        home: process.env.HOME,
        uid: process.getuid(),
        mcp: true,
        sentinel: process.env.SPLIT_ACCEPTANCE_SENTINEL === "synthetic-split-sentinel",
        controlIsolated: true,
        processFixture,
      }),
    )
  } finally {
    await client.close()
  }
}

function testAudio() {
  const sampleRate = 8_000
  const byteCount = sampleRate * 4 * 2
  const bytes = Buffer.alloc(44 + byteCount)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(sampleRate, 24)
  bytes.writeUInt32LE(sampleRate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(byteCount, 40)
  return bytes
}

let sessionCwd
async function writeProjectFixtures() {
  assert(sessionCwd, "session cwd required")
  const dir = join(sessionCwd, "fixture % #")
  await mkdir(dir, { recursive: true })
  const png = join(dir, "sample.png")
  const wav = join(dir, "sample.wav")
  const markdown = join(dir, "100%.md")
  await Promise.all([
    writeFile(markdown, "# Split project fixture\n\n![Relative image](sample.png)\n"),
    writeFile(
      png,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9v8AAAAASUVORK5CYII=",
        "base64",
      ),
    ),
    writeFile(wav, testAudio()),
  ])
  return [
    `[Open project text](${pathToFileURL(markdown)})`,
    `[Open project image](${pathToFileURL(png)})`,
    `[Open project audio](${pathToFileURL(wav)})`,
  ].join("\n\n")
}

for await (const line of lines) {
  if (line.trim() === "") continue
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  try {
    if (method === "initialize") {
      send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
          authMethods: [],
        },
      })
    } else if (method === "session/new" || method === "session/load") {
      sessionCwd = params.cwd ?? sessionCwd
      if (method === "session/new") await checkMcp(params.mcpServers ?? [])
      send({ id, result: method === "session/new" ? { sessionId } : {} })
    } else if (method === "session/prompt") {
      checkpoint = "project prompt artifacts"
      const text = await writeProjectFixtures()
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        },
      })
      send({ id, result: { stopReason: "end_turn" } })
    } else {
      send({ id, result: {} })
    }
  } catch {
    send({ id, error: { code: -32603, message: `split fixture failed at ${checkpoint}` } })
  }
}

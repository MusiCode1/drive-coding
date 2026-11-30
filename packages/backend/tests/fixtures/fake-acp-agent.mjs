/**
 * fake-acp-agent.mjs — the smallest thing that is really an ACP agent.
 *
 * Enough of the protocol for a session host to initialize, open a session and
 * run a turn: `initialize`, `session/new`, `session/prompt` (which streams one
 * chunk and ends the turn), plus `_test/exit`. Deterministic and offline, so a
 * test can assert on exact text without a model in the loop.
 *
 * With DC_PROCESS_FIXTURE=1, spawns a child + CPU/RSS grandchild for process metrics preview.
 */
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"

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
  if (!PROCESS_FIXTURE) return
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
      if (Number.isSafeInteger(grandchildPid) && grandchildPid > 0) return
    }
  } finally {
    output.close()
    child.stdout?.destroy()
  }
}

void startProcessFixture()

let buf = ""
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)

process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buf += chunk
  let nl = buf.indexOf("\n")
  while (nl !== -1) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    nl = buf.indexOf("\n")
    if (line.trim() === "") continue
    let m
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    if (m.method === "_test/exit") process.exit(0)
    if (m.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: m.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, promptCapabilities: { image: false } },
          authMethods: [],
        },
      })
    } else if (m.method === "session/new") {
      send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "fixture-session-1" } })
    } else if (m.method === "session/load") {
      send({ jsonrpc: "2.0", id: m.id, result: {} })
    } else if (m.method === "session/prompt") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: m.params?.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "FIXTURE-REPLY" },
          },
        },
      })
      send({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } })
    } else if (m.id !== undefined) {
      send({ jsonrpc: "2.0", id: m.id, result: {} })
    }
  }
})
process.stdin.on("end", () => process.exit(0))

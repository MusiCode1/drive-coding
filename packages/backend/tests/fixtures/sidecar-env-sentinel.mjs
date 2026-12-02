/**
 * Writes the child process env to SENTINEL_OUT (for release-entry contract tests).
 * Implements minimal ACP for _drive/ping via unix transport (not used here — only env dump).
 */
import { writeFileSync } from "node:fs"

const out = process.env.SENTINEL_OUT
if (out) {
  const redacted = { ...process.env }
  writeFileSync(out, JSON.stringify(redacted, null, 0), "utf8")
}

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
    } else if (m.id !== undefined) {
      send({ jsonrpc: "2.0", id: m.id, result: {} })
    }
  }
})
process.stdin.on("end", () => process.exit(0))
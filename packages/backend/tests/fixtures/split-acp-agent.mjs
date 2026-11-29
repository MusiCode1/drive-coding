import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { createInterface } from "node:readline"
import { randomUUID } from "node:crypto"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

const sessionId = randomUUID()
const agentId = process.env.DRIVE_CODING_AGENT_ID
const lines = createInterface({ input: process.stdin })
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
let checkpoint = "ACP request"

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
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers },
  }))
  try {
    checkpoint = "MCP identity request"
    const response = await client.callTool({ name: "session_whoami", arguments: {} })
    checkpoint = "MCP identity tool result"
    assert(!response.isError)
    checkpoint = "MCP agent id"
    assert.equal(JSON.parse(response.content[0].text).agent, agentId)
    checkpoint = "fixture proof file"
    await writeFile(`/shared/acp/${agentId}.fixture.json`, JSON.stringify({
      home: process.env.HOME,
      uid: process.getuid(),
      mcp: true,
      sentinel: process.env.SPLIT_ACCEPTANCE_SENTINEL === "synthetic-split-sentinel",
    }))
  } finally {
    await client.close()
  }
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
      if (method === "session/new") await checkMcp(params.mcpServers ?? [])
      send({ id, result: method === "session/new" ? { sessionId } : {} })
    } else if (method === "session/prompt") {
      send({ id, result: { stopReason: "end_turn" } })
    } else {
      send({ id, result: {} })
    }
  } catch {
    send({ id, error: { code: -32603, message: `split fixture failed at ${checkpoint}` } })
  }
}

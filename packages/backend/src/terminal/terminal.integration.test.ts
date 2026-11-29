/**
 * Real tmux + Bun.Terminal path (Linux + harness deps only).
 */
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { afterEach, describe, expect, it } from "vitest"
import { WebSocket, WebSocketServer } from "ws"
import { createInMemoryAgentRegistry } from "../agents/registry.js"
import { registerTerminalHttp } from "../delivery/http-terminal.js"
import { createTerminalWsHandler, rejectUpgrade } from "../delivery/ws-terminal.js"
import { createTerminalAccessVerifier } from "./access.js"
import { terminalRuntimeAvailable } from "./platform.js"
import { createTerminalRegistry } from "./registry.js"

const linuxBun = terminalRuntimeAvailable()

function readTerminal(ws: WebSocket, acknowledge = (bytes: number) => sendAck(ws, bytes)) {
  let output = ""
  const contains = (marker: string) =>
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Remove ANSI CSI from the real PTY stream.
    output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").includes(marker)
  const listeners = new Set<() => void>()
  ws.on("message", (data) => {
    const chunk = String(data)
    output += chunk
    acknowledge(Array.isArray(data) ? Buffer.concat(data).length : data.byteLength)
    for (const listener of listeners) listener()
  })
  return {
    write: (data: string) => ws.send(JSON.stringify({ type: "input", data })),
    async waitFor(marker: string): Promise<void> {
      if (contains(marker)) return
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(listener)
          reject(
            new Error(
              `PTY output did not contain ${marker}: ${JSON.stringify(output.slice(-1000))}`,
            ),
          )
        }, 3000)
        const listener = () => {
          if (!contains(marker)) return
          clearTimeout(timer)
          listeners.delete(listener)
          resolve()
        }
        listeners.add(listener)
      })
    },
  }
}

function sendAck(ws: WebSocket, bytes: number): void {
  ws.send(JSON.stringify({ type: "ack", bytes }))
}

describe.skipIf(!linuxBun)("real Bun PTY and tmux", () => {
  it("keeps one shell through busy clients, disconnect, reconnect, Ctrl+C and explicit end", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-term-pty-"))
    const cwd = join(root, "workspace")
    mkdirSync(cwd)
    const env = {
      ...process.env,
      DC_DEPLOYMENT_DIR: join(root, "deploy"),
      HOME: root,
      SHELL: "/bin/bash",
    }
    const origin = "https://app.example"
    const config = {
      terminal: {
        enabled: true,
        allowedRoot: root,
        accessTeamDomain: "team.cloudflareaccess.com",
        audience: "aud-test",
        allowedUsers: ["user@test", "other@test"],
      },
      publicBaseUrl: origin,
    }
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = { ...(await exportJWK(publicKey)), alg: "RS256", kid: "t1" }
    const access = createTerminalAccessVerifier(config, { testJwks: { keys: [jwk] } })
    const registry = createInMemoryAgentRegistry()
    const agent = await registry.create({ cwd, cliKind: "cursor" })
    const terminal = createTerminalRegistry({ config, env, registry, access, fallbackPort: 4999 })
    const handler = createTerminalWsHandler({ terminal, access, env })
    const server = createServer()
    const wss = new WebSocketServer({ noServer: true })
    try {
      const opens = await Promise.all([
        terminal.openForAgent(agent.id, "user@test"),
        terminal.openForAgent(agent.id, "user@test"),
      ])
      const result = opens[0]
      if (!result || !("id" in result)) throw new Error("terminal setup failed")
      expect(opens[1]).toEqual(result)

      server.on("upgrade", (req, socket, head) => {
        void handler.authenticateUpgrade(req, result.id).then((gate) => {
          if (!gate.ok) {
            rejectUpgrade(socket, gate.status, gate.message)
            return
          }
          wss.handleUpgrade(req, socket, head, (ws) => {
            if (handler.isBusy(result.id)) ws.close(4409)
            else handler.attach(ws, result.id, gate.auth)
          })
        })
      })
      server.listen(0, "127.0.0.1")
      await once(server, "listening")
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("test listener unavailable")
      const token = await bearer(privateKey, "user@test")
      const connect = () => {
        const client = new WebSocket(`ws://127.0.0.1:${address.port}/ws/terminal/${result.id}`, {
          headers: { Origin: origin, "Cf-Access-Jwt-Assertion": token },
        })
        client.on("error", () => {
          // The awaited event rejects with this error.
        })
        return client
      }

      const ws = connect()
      const first = readTerminal(ws)
      await once(ws, "open")
      first.write("printf '%s%s\\n' START ED\r")
      await first.waitFor("STARTED")
      first.write("printf 'CWD=%s\\n' \"$PWD\"\r")
      await first.waitFor(`CWD=${realpathSync(cwd)}`)
      ws.send(JSON.stringify({ type: "resize", cols: 103, rows: 37 }))
      first.write(
        "for i in {1..8}; do stty size; sleep 0.15; done; printf '%s%s\\n' SIZE CHECKED\r",
      )
      await first.waitFor("SIZECHECKED")
      await first.waitFor("36 103")

      const busy = connect()
      expect((await once(busy, "close"))[0]).toBe(4409)
      first.write(
        "bash -c 'trap \"exit 130\" INT; printf \"%s%s\\n\" FORE GROUND; while :; do sleep 30; done'; printf '%s%s\\n' INTERRUPT ED\r",
      )
      await first.waitFor("FOREGROUND")
      first.write("\u0003")
      await first.waitFor("INTERRUPTED")

      first.write("printf '%s%s\\n' WAIT ING; sleep 0.7; printf '%s%s\\n' STILL ALIVE\r")
      await first.waitFor("WAITING")
      const closed = once(ws, "close")
      ws.close()
      await closed
      const reconnected = connect()
      let heldBytes: number | undefined
      const next = readTerminal(reconnected, (bytes) => {
        if (heldBytes === undefined) sendAck(reconnected, bytes)
        else heldBytes += bytes
      })
      await next.waitFor("STILLALIVE")

      // Allow each burst to be drawn before sending the next one. Wait for the
      // display client to detach before releasing ACKs.
      reconnected.send(JSON.stringify({ type: "resize", cols: 220, rows: 65 }))
      next.write("for i in {1..8}; do stty size; sleep 0.15; done; printf '%s%s\\n' BURST READY\r")
      await next.waitFor("BURSTREADY")
      await next.waitFor("64 220")
      const tmuxSession = terminal.tmuxAttachSession(result.id)
      if (!tmuxSession) throw new Error("terminal session missing")
      const displayClients = () =>
        execFileSync(
          "tmux",
          [
            "-S",
            terminal.tmuxSocketPath(),
            "list-clients",
            "-t",
            tmuxSession,
            "-F",
            "#{client_pid}",
          ],
          { encoding: "utf8" },
        ).trim()
      expect(displayClients()).not.toBe("")
      heldBytes = 0
      next.write(
        "for i in {1..20}; do head -c 9000 /dev/urandom | base64 -w 220; sleep 0.12; done; printf '%s%s\\n' BURST DONE\r",
      )
      await expect.poll(displayClients, { timeout: 6000, interval: 100 }).toBe("")
      const bytes = heldBytes
      heldBytes = undefined
      expect(bytes).toBeGreaterThan(0)
      sendAck(reconnected, bytes)
      await next.waitFor("\x18\x1bc")
      await next.waitFor("BURSTDONE")
      expect(reconnected.readyState).toBe(WebSocket.OPEN)

      const ended = once(reconnected, "close")
      expect(terminal.end(result.id, "user@test")).toBe(true)
      expect((await ended)[0]).toBe(4410)
      expect(await terminal.getForAgent(agent.id, "user@test")).toEqual({ state: "ended" })
    } finally {
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      server.close()
      terminal.shutdown()
      rmSync(root, { recursive: true, force: true })
    }
  }, 18_000)
})

async function bearer(privateKey: Parameters<SignJWT["sign"]>[0], email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "RS256", kid: "t1" })
    .setIssuer("https://team.cloudflareaccess.com")
    .setAudience("aud-test")
    .setExpirationTime("2h")
    .sign(privateKey)
}

describe.skipIf(!linuxBun)("terminal HTTP integration", () => {
  const savedDeployment = process.env.DC_DEPLOYMENT_DIR
  let workDir: string

  afterEach(() => {
    if (savedDeployment === undefined) delete process.env.DC_DEPLOYMENT_DIR
    else process.env.DC_DEPLOYMENT_DIR = savedDeployment
  })

  it("POST then GET running; DELETE ends", async () => {
    workDir = mkdtempSync(join(tmpdir(), "dc-term-int-"))
    const allowedRoot = realpathSync(workDir)
    process.env.DC_DEPLOYMENT_DIR = join(workDir, "deploy")
    mkdirSync(allowedRoot, { recursive: true })
    const agentCwd = join(allowedRoot, "proj")
    mkdirSync(agentCwd)

    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"

    const config = {
      terminal: {
        enabled: true,
        allowedRoot,
        accessTeamDomain: "team.cloudflareaccess.com",
        audience: "aud-test",
        allowedUsers: ["user@test", "other@test"],
      },
      publicBaseUrl: "https://app.example",
      port: 4999,
    }

    const registry = createInMemoryAgentRegistry()
    const agent = await registry.create({
      cwd: agentCwd,
      cliKind: "cursor",
    })
    const access = createTerminalAccessVerifier(config, { testJwks: { keys: [jwk] } })
    const terminal = createTerminalRegistry({
      config,
      env: process.env,
      registry,
      access,
      fallbackPort: 4999,
    })

    const app = new Hono()
    registerTerminalHttp(app, { terminal, access, config })
    const token = await bearer(privateKey, "user@test")
    const headers = {
      Origin: "https://app.example",
      "Cf-Access-Jwt-Assertion": token,
    }

    const unopened = await app.request(`/api/agents/${agent.id}/terminal`, {
      headers: { "Cf-Access-Jwt-Assertion": token },
    })
    expect(await unopened.json()).toEqual({ state: "available" })
    const rejected = await app.request(`/api/agents/${agent.id}/terminal`, {
      method: "POST",
      headers: { Origin: "https://app.example" },
    })
    expect(rejected.status).toBe(401)
    expect(existsSync(join(workDir, "deploy", "terminal"))).toBe(false)

    const post = await app.request(`/api/agents/${agent.id}/terminal`, {
      method: "POST",
      headers,
    })
    expect(post.status).toBe(200)
    const opened = (await post.json()) as { id: string; machine: string; cwd: string }
    expect(opened.cwd).toBe(realpathSync(agentCwd))

    const get = await app.request(`/api/agents/${agent.id}/terminal`, { headers })
    const snap = (await get.json()) as { state: string; terminal?: { id: string } }
    expect(snap.state).toBe("running")
    expect(snap.terminal?.id).toBe(opened.id)

    const otherUser = await bearer(privateKey, "other@test")
    const deniedEnd = await app.request(`/api/terminals/${opened.id}`, {
      method: "DELETE",
      headers: { ...headers, "Cf-Access-Jwt-Assertion": otherUser },
    })
    expect(deniedEnd.status).toBe(404)

    const del = await app.request(`/api/terminals/${opened.id}`, { method: "DELETE", headers })
    expect(del.status).toBe(204)

    const afterEnd = await app.request(`/api/agents/${agent.id}/terminal`, {
      headers: { "Cf-Access-Jwt-Assertion": token },
    })
    const endedSnap = (await afterEnd.json()) as { state: string }
    expect(endedSnap.state).toBe("ended")

    terminal.shutdown()
  })

  it("returns 404 when disabled", async () => {
    const app = new Hono()
    const config = { terminal: { enabled: false }, port: 4998 }
    const registry = createInMemoryAgentRegistry()
    const agent = await registry.create({ cwd: "/tmp", cliKind: "cursor" })
    const access = createTerminalAccessVerifier(config, undefined)
    const terminal = createTerminalRegistry({
      config,
      env: process.env,
      registry,
      access,
      fallbackPort: 4998,
    })
    registerTerminalHttp(app, { terminal, access, config })
    const res = await app.request(`/api/agents/${agent.id}/terminal`)
    expect(res.status).toBe(404)
    terminal.shutdown()
  })

  it("rejects cwd outside allowed root", async () => {
    workDir = mkdtempSync(join(tmpdir(), "dc-term-guard-"))
    const allowedPath = join(workDir, "allowed")
    mkdirSync(allowedPath, { recursive: true })
    const allowedRoot = realpathSync(allowedPath)
    const outside = join(workDir, "outside")
    mkdirSync(outside)
    const config = {
      terminal: {
        enabled: true,
        allowedRoot,
        accessTeamDomain: "team.cloudflareaccess.com",
        audience: "aud-test",
        allowedUsers: ["user@test"],
      },
      publicBaseUrl: "https://x",
    }
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    jwk.alg = "RS256"
    jwk.kid = "t1"
    const registry = createInMemoryAgentRegistry()
    const agent = await registry.create({ cwd: outside, cliKind: "cursor" })
    const access = createTerminalAccessVerifier(config, { testJwks: { keys: [jwk] } })
    const terminal = createTerminalRegistry({
      config,
      env: process.env,
      registry,
      access,
      fallbackPort: 4997,
    })
    const token = await bearer(privateKey, "user@test")
    const res = await app_request(terminal, access, config, agent.id, token)
    expect(res.status).toBe(403)
    terminal.shutdown()
  })
})

async function app_request(
  terminal: ReturnType<typeof createTerminalRegistry>,
  access: ReturnType<typeof createTerminalAccessVerifier>,
  config: { terminal?: { enabled?: boolean }; publicBaseUrl?: string },
  agentId: string,
  token: string,
): Promise<Response> {
  const app = new Hono()
  registerTerminalHttp(app, { terminal, access, config })
  return app.request(`/api/agents/${agentId}/terminal`, {
    method: "POST",
    headers: { Origin: "https://x", "Cf-Access-Jwt-Assertion": token },
  })
}

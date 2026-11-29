/**
 * Real tmux + Bun.Terminal path (Linux + harness deps only).
 */
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { afterEach, describe, expect, it } from "vitest"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { createInMemoryAgentRegistry } from "../agents/registry.js"
import { registerTerminalHttp } from "../delivery/http-terminal.js"
import { createTerminalAccessVerifier } from "./access.js"
import { terminalRuntimeAvailable } from "./platform.js"
import { createTerminalRegistry } from "./registry.js"

const linuxBun = terminalRuntimeAvailable()

async function bearer(privateKey: CryptoKey, email: string): Promise<string> {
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
        allowedUsers: ["user@test"],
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

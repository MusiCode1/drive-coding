import type { Hono } from "hono"
import type { TerminalAccessVerifier } from "../terminal/access.js"
import { terminalFeatureActive } from "../terminal/access.js"
import { terminalRuntimeAvailable } from "../terminal/platform.js"
import type { TerminalRegistry } from "../terminal/registry.js"

function terminalInactive(config: { terminal?: { enabled?: boolean } }): boolean {
  return !terminalFeatureActive(config) || !terminalRuntimeAvailable()
}

function headerRecord(c: {
  req: { header: (n: string) => string | undefined; raw?: { headers: Headers } }
}): Record<string, string | undefined> {
  const origin = c.req.header("Origin")
  const cookie = c.req.header("Cookie")
  const jwt = c.req.header("Cf-Access-Jwt-Assertion")
  return { Origin: origin, Cookie: cookie, "Cf-Access-Jwt-Assertion": jwt }
}

export function registerTerminalHttp(
  app: Hono,
  deps: {
    terminal: TerminalRegistry
    access: TerminalAccessVerifier
    config: { terminal?: { enabled?: boolean } }
  },
): void {
  app.get("/api/agents/:agentId/terminal", async (c) => {
    if (terminalInactive(deps.config)) return c.json({ error: "not found" }, 404)
    const auth = await deps.access.verifyHttpGet(headerRecord(c), c.req.header("Origin"))
    if (!("email" in auth)) return c.json({ error: auth.message }, auth.status)
    const agentId = c.req.param("agentId")
    const snap = await deps.terminal.getForAgent(agentId, auth.email)
    if ("status" in snap) return c.json(snap.body, snap.status)
    return c.json(snap)
  })

  app.post("/api/agents/:agentId/terminal", async (c) => {
    if (terminalInactive(deps.config)) return c.json({ error: "not found" }, 404)
    const auth = await deps.access.verifyHttpWrite(headerRecord(c), c.req.header("Origin"))
    if (!("email" in auth)) return c.json({ error: auth.message }, auth.status)
    const agentId = c.req.param("agentId")
    const opened = await deps.terminal.openForAgent(agentId, auth.email)
    if ("status" in opened) return c.json(opened.body, opened.status)
    return c.json(opened)
  })

  app.delete("/api/terminals/:id", async (c) => {
    if (terminalInactive(deps.config)) return c.json({ error: "not found" }, 404)
    const auth = await deps.access.verifyHttpWrite(headerRecord(c), c.req.header("Origin"))
    if (!("email" in auth)) return c.json({ error: auth.message }, auth.status)
    const id = c.req.param("id")
    const ok = deps.terminal.end(id, auth.email)
    if (!ok) return c.json({ error: "not found" }, 404)
    return c.body(null, 204)
  })
}

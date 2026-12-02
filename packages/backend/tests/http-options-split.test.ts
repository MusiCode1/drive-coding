import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const { Hono } = await import("hono")
const { registerHttpOptions } = await import("../src/delivery/http-options.js")

describe("GET /api/options in split deployment", () => {
  it("includes projectRoots in launcher socket order", async () => {
    const app = new Hono()
    registerHttpOptions(app, {
      env: {
        AGENT_LAUNCHER_SOCKET: "/run/ctl.sock",
        DC_LAUNCHER_CWD_ROOTS: "/srv/a:/srv/b",
      } as NodeJS.ProcessEnv,
    })
    const res = await app.request("/api/options")
    expect(res.status).toBe(200)
    const body = (await res.json()) as { homeDir: string; projectRoots?: string[] }
    expect(body.projectRoots).toEqual([resolve("/srv/a"), resolve("/srv/b")])
  })
})
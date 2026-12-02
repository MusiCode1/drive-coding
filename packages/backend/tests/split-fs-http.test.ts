import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startDcFilesServer } from "@drive-coding/project-files/service"
import { afterEach, describe, expect, it } from "vitest"

const { Hono } = await import("hono")
const { registerFsBrowseHttp } = await import("../src/delivery/http-history.js")
const { registerFsFileHttp } = await import("../src/delivery/http-fs-file.js")

const temps: string[] = []

afterEach(async () => {
  for (const t of temps.splice(0)) {
    await rm(t, { recursive: true, force: true })
  }
})

describe("split fs HTTP routing", () => {
  it("routes project browse/read through dc-files", async () => {
    const root = await mkdtemp(join(tmpdir(), "be-split-fs-"))
    temps.push(root)
    const projects = join(root, "projects")
    const state = join(root, "state")
    await mkdir(projects, { recursive: true })
    await mkdir(join(state, "recordings"), { recursive: true })
    await writeFile(join(projects, "note.md"), "# hi")

    const socket = join(root, "files.sock")
    const env = { DC_LAUNCHER_CWD_ROOTS: projects } as NodeJS.ProcessEnv
    const filesServer = await startDcFilesServer({ socketPath: socket, env })

    const splitFile = {
      projectRoots: [projects],
      beServeRoots: [join(state, "recordings"), join(state, "cache", "proxy")],
      filesSocket: socket,
    }

    const app = new Hono()
    registerFsBrowseHttp(app, { splitFile })
    registerFsFileHttp(app, { splitFile })

    try {
      const browse = await app.request(
        `/api/fs/browse?path=${encodeURIComponent(projects)}`,
      )
      expect(browse.status).toBe(200)
      const listed = (await browse.json()) as { entries: { name: string }[] }
      expect(listed.entries.some((e) => e.name === "note.md")).toBe(true)

      const file = await app.request(
        `/api/fs/file?uri=${encodeURIComponent(`file://${join(projects, "note.md")}`)}`,
      )
      expect(file.status).toBe(200)
      expect(await file.text()).toContain("# hi")

      const denied = await app.request(`/api/fs/browse?path=${encodeURIComponent("/etc")}`)
      expect(denied.status).toBe(403)
    } finally {
      await filesServer.close()
    }
  })
})
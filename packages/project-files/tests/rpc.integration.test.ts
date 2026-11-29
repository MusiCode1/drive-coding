import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { dcFilesBrowse, dcFilesRead, dcFilesStat } from "../src/client/dc-files-client.js"
import { startDcFilesServer } from "../src/service/dc-files-server.js"

const temps: string[] = []

afterEach(async () => {
  for (const t of temps.splice(0)) {
    await rm(t, { recursive: true, force: true })
  }
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pf-rpc-"))
  temps.push(root)
  const projects = join(root, "projects")
  await mkdir(projects, { recursive: true })
  await writeFile(join(projects, "hello.txt"), "שלום עולם")
  const socket = join(root, "svc.sock")
  const env = {
    DC_LAUNCHER_CWD_ROOTS: projects,
  } as NodeJS.ProcessEnv
  const server = await startDcFilesServer({ socketPath: socket, env })
  return { root, projects, socket, server, env }
}

describe("dc-files RPC", () => {
  it("browse + read + stat via unix socket", async () => {
    const { projects, socket, server } = await fixture()
    try {
      const listed = await dcFilesBrowse(socket, { path: projects })
      expect(listed.ok).toBe(true)
      if (!listed.ok) return
      expect(listed.entries.some((e) => e.name === "hello.txt")).toBe(true)

      const filePath = join(projects, "hello.txt")
      const st = await dcFilesStat(socket, filePath)
      expect(st.ok).toBe(true)
      if (!st.ok) return
      expect(st.fileSize).toBeGreaterThan(0)

      const body = await dcFilesRead(socket, { path: filePath, hasRange: false })
      expect(body.ok).toBe(true)
      if (!body.ok) return
      expect(new TextDecoder().decode(body.bytes)).toContain("שלום")
    } finally {
      await server.close()
    }
  })

  it("rejects paths outside configured roots", async () => {
    const { socket, server } = await fixture()
    try {
      const st = await dcFilesStat(socket, "/etc/passwd")
      expect(st.ok).toBe(false)
      if (st.ok) return
      expect(st.status).toBe(403)
    } finally {
      await server.close()
    }
  })

})
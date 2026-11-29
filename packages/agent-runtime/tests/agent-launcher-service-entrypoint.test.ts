import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { callLauncher } from "../src/client/platform/launcher-rpc.js"

const servicePath = fileURLToPath(
  new URL("../src/host/bin/agent-launcher-service.ts", import.meta.url),
)

function bunExecutable(): string {
  const which = spawnSync("which", ["bun"], { encoding: "utf8" })
  if (which.status === 0 && which.stdout.trim() !== "") return which.stdout.trim()
  return "bun"
}

describe("agent-launcher-service CLI entrypoint", () => {
  const children: ChildProcess[] = []
  const roots: string[] = []

  afterEach(() => {
    for (const child of children.splice(0)) {
      child.kill("SIGTERM")
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  it("binds AGENT_LAUNCHER_SOCKET and answers ping when executed as main", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-launcher-cli-"))
    roots.push(root)
    const controlSocket = join(root, "control", "launcher.sock")
    mkdirSync(dirname(controlSocket), { recursive: true })

    const child = spawn(bunExecutable(), [servicePath], {
      env: { ...process.env, AGENT_LAUNCHER_SOCKET: controlSocket },
      stdio: ["ignore", "pipe", "pipe"],
    })
    children.push(child)

    const deadline = Date.now() + 15_000
    while (!existsSync(controlSocket) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50))
      if (child.exitCode !== null) break
    }
    expect(existsSync(controlSocket)).toBe(true)

    const ping = await callLauncher(controlSocket, { op: "ping" })
    expect(ping).toEqual({ ok: true })
  })

  it("negative control: source must gate auto-start on import.meta.main", () => {
    const src = readFileSync(servicePath, "utf8")
    expect(src).toMatch(/if\s*\(\s*import\.meta\.main\s*\)/)
    expect(src).toMatch(/runLauncherService\s*\(\s*control/)
  })

  it("negative control: import without main does not create the control socket", () => {
    const root = mkdtempSync(join(tmpdir(), "dc-launcher-cli-"))
    roots.push(root)
    const controlSocket = join(root, "control", "launcher.sock")
    const importer = join(root, "import-only.mjs")
    writeFileSync(
      importer,
      [
        `import ${JSON.stringify(servicePath)};`,
        `import { existsSync } from "node:fs";`,
        `console.log(existsSync(${JSON.stringify(controlSocket)}) ? "bound" : "idle");`,
      ].join("\n"),
    )
    const res = spawnSync(bunExecutable(), [importer], {
      env: { ...process.env, AGENT_LAUNCHER_SOCKET: controlSocket },
      encoding: "utf8",
    })
    expect(res.status).toBe(0)
    expect(res.stdout?.trim()).toBe("idle")
    expect(existsSync(controlSocket)).toBe(false)
  })
})
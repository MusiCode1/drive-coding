/**
 * Release contract: AGENT_SIDECAR_ENTRY (dc-release-exec) must point at a runnable
 * backend bin that forwards agentEnv to the CLI and answers _drive/ping.
 */

import { type ChildProcess, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  encodeSidecarAgentEnv,
  SIDECAR_AGENT_ENV,
} from "@drive-coding/agent-runtime/sidecar-agent-env"
import { probeAgentSocket } from "@drive-coding/agent-runtime/sockets"
import { afterEach, describe, expect, it } from "vitest"

const here = fileURLToPath(new URL(".", import.meta.url))
const repoRoot = join(here, "..", "..", "..")
const contractEntry = join(repoRoot, "packages", "backend", "src", "bin", "agent-sidecar.ts")
const brokenNoConsume = join(here, "fixtures", "broken-no-consume-entry.ts")
const sentinelCli = join(here, "fixtures", "sidecar-env-sentinel.mjs")
const dcReleaseExec = join(repoRoot, "deploy", "container", "agent-runtime", "dc-release-exec")

const kids: ChildProcess[] = []
const dirs: string[] = []

function releaseSidecarEntry(): string {
  const text = readFileSync(dcReleaseExec, "utf8")
  const m = text.match(/AGENT_SIDECAR_ENTRY="\$\{root\}(\/[^"]+)"/)
  if (m === null || m[1] === undefined)
    throw new Error("could not parse AGENT_SIDECAR_ENTRY from dc-release-exec")
  return join(repoRoot, m[1])
}

async function waitForFile(path: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (existsSync(path)) return
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`file never appeared: ${path}`)
}

async function waitForSocket(socket: string, ms = 20_000): Promise<void> {
  await waitForFile(socket, ms)
}

function assertAgentEnvContract(
  cliEnv: Record<string, string>,
  sentinel: Record<string, string>,
): void {
  for (const [key, value] of Object.entries(sentinel)) {
    if (cliEnv[key] !== value) {
      throw new Error(`sentinel key ${key}: expected ${value}, got ${cliEnv[key] ?? "(missing)"}`)
    }
  }
  if (SIDECAR_AGENT_ENV in cliEnv) {
    throw new Error("DC_SIDECAR_AGENT_ENV leaked to CLI")
  }
}

type StartOpts = {
  entry: string
  agentEnv?: Record<string, string>
  sentinelOut?: string
  waitSocketMs?: number
}

async function startSidecar(
  opts: StartOpts,
): Promise<{ socket: string; envOut: string; child: ChildProcess }> {
  const dir = mkdtempSync(join(tmpdir(), "rel-entry-"))
  dirs.push(dir)
  const socket = join(dir, "a.sock")
  const envOut = opts.sentinelOut ?? join(dir, "cli-env.json")
  const payload = opts.agentEnv === undefined ? undefined : encodeSidecarAgentEnv(opts.agentEnv)
  const child = spawn(
    "bun",
    [
      opts.entry,
      "--agent-id",
      "rel-contract",
      "--cli-kind",
      "cursor",
      "--cwd",
      tmpdir(),
      "--socket",
      socket,
    ],
    {
      env: {
        ...process.env,
        LOG_LEVEL: "silent",
        CLI_SPECS_JSON: JSON.stringify({
          cursor: { bin: "node", args: [sentinelCli] },
        }),
        SENTINEL_OUT: envOut,
        ...(payload === undefined ? {} : { [SIDECAR_AGENT_ENV]: payload }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  kids.push(child)
  await waitForSocket(socket, opts.waitSocketMs ?? 20_000)
  return { socket, envOut, child }
}

afterEach(() => {
  for (const k of kids) k.kill("SIGKILL")
  kids.length = 0
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

describe("AGENT_SIDECAR_ENTRY release contract", () => {
  it("dc-release-exec points at the real backend contract entry", () => {
    const fromScript = releaseSidecarEntry()
    expect(fromScript).toBe(contractEntry)
    expect(existsSync(contractEntry)).toBe(true)
    expect(readFileSync(contractEntry, "utf8").trim().length).toBeGreaterThan(20)
  })

  it("contract entry runs until the socket answers _drive/ping", async () => {
    const { socket } = await startSidecar({ entry: contractEntry })
    expect((await probeAgentSocket(socket)).state).toBe("alive")
  }, 30_000)

  it("forwards agentEnv to the CLI and strips DC_SIDECAR_AGENT_ENV", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rel-sent-"))
    dirs.push(dir)
    const envOut = join(dir, "cli-env.json")
    const sentinel = { SENTINEL_KEY: "arrived" }
    const { socket } = await startSidecar({
      entry: contractEntry,
      agentEnv: sentinel,
      sentinelOut: envOut,
    })
    expect((await probeAgentSocket(socket)).state).toBe("alive")
    await waitForFile(envOut)
    const cliEnv = JSON.parse(readFileSync(envOut, "utf8")) as Record<string, string>
    assertAgentEnvContract(cliEnv, sentinel)
  }, 30_000)

  it("negative control: empty entry never binds (gate would fail)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rel-empty-"))
    dirs.push(dir)
    const empty = join(dir, "empty-sidecar.ts")
    writeFileSync(empty, "")
    await expect(startSidecar({ entry: empty, waitSocketMs: 2500 })).rejects.toThrow(
      /file never appeared/,
    )
  }, 10_000)

  it("negative control: skipping consumeSidecarAgentEnv fails the env contract", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rel-skip-"))
    dirs.push(dir)
    const envOut = join(dir, "cli-env.json")
    const sentinel = { SENTINEL_KEY: "arrived" }
    const { socket } = await startSidecar({
      entry: brokenNoConsume,
      agentEnv: sentinel,
      sentinelOut: envOut,
    })
    expect((await probeAgentSocket(socket)).state).toBe("alive")
    await waitForFile(envOut)
    const cliEnv = JSON.parse(readFileSync(envOut, "utf8")) as Record<string, string>
    expect(() => assertAgentEnvContract(cliEnv, sentinel)).toThrow(
      /DC_SIDECAR_AGENT_ENV|sentinel key/,
    )
    expect(cliEnv[SIDECAR_AGENT_ENV]).toBeTruthy()
  }, 30_000)
})

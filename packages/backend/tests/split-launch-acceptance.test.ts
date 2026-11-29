/**
 * split-launch-acceptance.test.ts — synthetic acceptance for M2 split launch (no live slot).
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { launchOrAttachAgent, stopAgentUnit } from "@drive-coding/agent-runtime/client"
import * as localPlatform from "../../agent-runtime/src/client/platform/local.js"
import { agentSocketPath, probeAgentSocket } from "@drive-coding/agent-runtime/sockets"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveChildAgentBaseUrl } from "../src/child-agent-base.js"
import { buildAgentPromptText } from "../src/prompts/index.js"
import { startMockLauncher } from "./split-launch-mock-launcher.js"

const urlConfig = { host: "0.0.0.0", port: 18400 }

function splitEnv(root: string, childBase = "http://dc-be-reachable.test:18400") {
  const deploymentDir = join(root, "acp")
  const controlSocket = join(root, "control", "launcher.sock")
  return {
    env: {
      AGENT_LAUNCHER_SOCKET: controlSocket,
      AGENT_CHILD_BASE_URL: childBase,
      DC_DEPLOYMENT_DIR: deploymentDir,
    } as NodeJS.ProcessEnv,
    deploymentDir,
    controlSocket,
  }
}

describe("split launch acceptance (synthetic)", () => {
  const roots: string[] = []
  const closers: Array<() => Promise<void>> = []

  afterEach(async () => {
    for (const close of closers.splice(0)) await close()
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
  })

  async function fixture() {
    const root = mkdtempSync(join(tmpdir(), "dc-split-acc-"))
    roots.push(root)
    const cfg = splitEnv(root)
    const launcher = await startMockLauncher(cfg.controlSocket, cfg.deploymentDir)
    closers.push(() => launcher.close())
    return { ...cfg, launcher }
  }

  it("launches two agents; stop one leaves the other alive", async () => {
    const { env, deploymentDir } = await fixture()
    const a = "00000000-0000-4000-8000-000000000001"
    const b = "00000000-0000-4000-8000-000000000002"
    const r1 = await launchOrAttachAgent({
      agentId: a,
      cliKind: "cursor",
      cwd: "/tmp/a",
      socketDir: deploymentDir,
      env,
    })
    const r2 = await launchOrAttachAgent({
      agentId: b,
      cliKind: "cursor",
      cwd: "/tmp/b",
      socketDir: deploymentDir,
      env,
    })
    expect(r1.kind).toBe("launched")
    expect(r2.kind).toBe("launched")
    expect(await stopAgentUnit(a, env)).toBe(true)
    const probeA = await probeAgentSocket(agentSocketPath(deploymentDir, a))
    const probeB = await probeAgentSocket(agentSocketPath(deploymentDir, b))
    expect(probeA.state).not.toBe("alive")
    expect(probeB.state).toBe("alive")
  })

  it("attachOnly on absent agent returns gone (no local fallback)", async () => {
    const { env, deploymentDir } = await fixture()
    const absent = "00000000-0000-4000-8000-000000000099"
    const res = await launchOrAttachAgent({
      agentId: absent,
      cliKind: "cursor",
      cwd: "/tmp/x",
      socketDir: deploymentDir,
      intent: "attachOnly",
      env,
    })
    expect(res.kind).toBe("gone")
  })

  it("fails explicit when launcher socket is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-split-acc-"))
    roots.push(root)
    const cfg = splitEnv(root)
    const localFactorySpy = vi.spyOn(localPlatform, "createLocalProcessPort")
    const localStartSpy = vi.fn()
    const realFactory = localPlatform.createLocalProcessPort
    localFactorySpy.mockImplementation((log) => {
      const port = realFactory(log)
      const realStart = port.start.bind(port)
      return {
        ...port,
        start: (input) => {
          localStartSpy(input)
          return realStart(input)
        },
      }
    })
    try {
      const res = await launchOrAttachAgent({
        agentId: "00000000-0000-4000-8000-000000000003",
        cliKind: "cursor",
        cwd: "/tmp",
        socketDir: cfg.deploymentDir,
        env: cfg.env,
      })
      expect(res.kind).toBe("failed")
      if (res.kind === "failed") expect(res.reason.length).toBeGreaterThan(0)
      expect(localFactorySpy).not.toHaveBeenCalled()
      expect(localStartSpy).not.toHaveBeenCalled()
    } finally {
      localFactorySpy.mockRestore()
    }
  })

  it("mid-RPC disconnect fails via real launcher RPC without local spawn", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-split-acc-"))
    roots.push(root)
    const deploymentDir = join(root, "acp")
    const controlSocket = join(root, "control", "launcher.sock")
    mkdirSync(deploymentDir, { recursive: true })
    mkdirSync(dirname(controlSocket), { recursive: true })
    const server = createServer((sock) => {
      sock.on("data", () => {
        sock.destroy()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.listen(controlSocket, () => resolve())
      server.on("error", reject)
    })
    closers.push(async () => {
      await new Promise<void>((r) => server.close(() => r()))
    })

    const localFactorySpy = vi.spyOn(localPlatform, "createLocalProcessPort")
    const localStartSpy = vi.fn()
    const realFactory = localPlatform.createLocalProcessPort
    localFactorySpy.mockImplementation((log) => {
      const port = realFactory(log)
      const realStart = port.start.bind(port)
      return {
        ...port,
        start: (input) => {
          localStartSpy(input)
          return realStart(input)
        },
      }
    })
    try {
      const res = await launchOrAttachAgent({
        agentId: "00000000-0000-4000-8000-000000000004",
        cliKind: "cursor",
        cwd: "/tmp",
        socketDir: deploymentDir,
        env: {
          AGENT_LAUNCHER_SOCKET: controlSocket,
          DC_DEPLOYMENT_DIR: deploymentDir,
        },
      })
      expect(res.kind).toBe("failed")
      if (res.kind === "failed") expect(res.reason).toBe("remote launch failed")
      expect(localFactorySpy).not.toHaveBeenCalled()
      expect(localStartSpy).not.toHaveBeenCalled()
    } finally {
      localFactorySpy.mockRestore()
    }
  })

  it("child prompt surface uses AGENT_CHILD_BASE_URL, not loopback", () => {
    const env = {
      AGENT_LAUNCHER_SOCKET: "/run/x.sock",
      AGENT_CHILD_BASE_URL: "http://dc-be-reachable.test:18400",
    }
    const base = resolveChildAgentBaseUrl(urlConfig, env)
    const text = buildAgentPromptText(
      { agentId: "00000000-0000-4000-8000-000000000004" },
      urlConfig,
      env,
    )
    expect(base).toBe("http://dc-be-reachable.test:18400")
    expect(text).toContain("http://dc-be-reachable.test:18400")
    expect(text).not.toMatch(/127\.0\.0\.1/)
  })

  it("split client receives launcher error text verbatim", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-split-acc-"))
    roots.push(root)
    const deploymentDir = join(root, "acp")
    const controlSocket = join(root, "control", "launcher.sock")
    mkdirSync(deploymentDir, { recursive: true })
    mkdirSync(dirname(controlSocket), { recursive: true })
    const unique = "dummy-unique-split-client-xyzzy"
    const server = createServer((sock) => {
      let buf = ""
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8")
        const i = buf.indexOf("\n")
        if (i === -1) return
        sock.write(`${JSON.stringify({ ok: false, error: unique })}\n`, () => sock.end())
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.listen(controlSocket, () => resolve())
      server.on("error", reject)
    })
    closers.push(async () => {
      await new Promise<void>((r) => server.close(() => r()))
    })
    const res = await launchOrAttachAgent({
      agentId: "00000000-0000-4000-8000-000000000006",
      cliKind: "cursor",
      cwd: "/tmp",
      socketDir: deploymentDir,
      env: {
        AGENT_LAUNCHER_SOCKET: controlSocket,
        DC_DEPLOYMENT_DIR: deploymentDir,
      },
    })
    expect(res.kind).toBe("failed")
    if (res.kind === "failed") expect(res.reason).toBe(unique)
  })

  it("re-attaches after relaunch path preserves decision order", async () => {
    const { env, deploymentDir } = await fixture()
    const id = "00000000-0000-4000-8000-000000000005"
    const first = await launchOrAttachAgent({
      agentId: id,
      cliKind: "cursor",
      cwd: "/tmp",
      socketDir: deploymentDir,
      env,
    })
    expect(first.kind).toBe("launched")
    const second = await launchOrAttachAgent({
      agentId: id,
      cliKind: "cursor",
      cwd: "/tmp",
      socketDir: deploymentDir,
      env,
    })
    expect(second.kind).toBe("attached")
  })
})

/**
 * split-launch-acceptance.test.ts — synthetic acceptance for M2 split launch (no live slot).
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  launchOrAttachAgent,
  stopAgentUnit,
} from "@drive-coding/agent-runtime/client"
import { agentSocketPath, probeAgentSocket } from "@drive-coding/agent-runtime/sockets"
import { afterEach, describe, expect, it } from "vitest"
import { buildAgentPromptText } from "../src/prompts/index.js"
import { resolveChildAgentBaseUrl } from "../src/child-agent-base.js"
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
    const res = await launchOrAttachAgent({
      agentId: "00000000-0000-4000-8000-000000000003",
      cliKind: "cursor",
      cwd: "/tmp",
      socketDir: cfg.deploymentDir,
      env: cfg.env,
    })
    expect(res.kind).toBe("failed")
    if (res.kind === "failed") expect(res.reason.length).toBeGreaterThan(0)
  })

  it("child prompt surface uses AGENT_CHILD_BASE_URL, not loopback", () => {
    const env = {
      AGENT_LAUNCHER_SOCKET: "/run/x.sock",
      AGENT_CHILD_BASE_URL: "http://dc-be-reachable.test:18400",
    }
    const base = resolveChildAgentBaseUrl(urlConfig, env)
    const text = buildAgentPromptText({ agentId: "00000000-0000-4000-8000-000000000004" }, urlConfig, env)
    expect(base).toBe("http://dc-be-reachable.test:18400")
    expect(text).toContain("http://dc-be-reachable.test:18400")
    expect(text).not.toMatch(/127\.0\.0\.1/)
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
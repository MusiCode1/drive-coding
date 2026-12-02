import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { decideAfterProbe } from "../src/client/launch-decision.js"
import { routeLaunchAfterProbe } from "../src/client/launch-orchestration.js"
import {
  type HandleLaunchDeps,
  handleLaunch,
  type LaunchReq,
} from "../src/host/launcher-handle-launch.js"

const agentId = "00000000-0000-4000-8000-000000000010"
const baseReq: LaunchReq = {
  op: "launch",
  agentId,
  cliKind: "cursor",
  cwd: "/tmp",
  modelOverride: null,
}

function env(root: string): NodeJS.ProcessEnv {
  return {
    DC_DEPLOYMENT_DIR: join(root, "acp"),
    DC_LAUNCHER_STATE_DIR: join(root, "state"),
    DC_LAUNCHER_CRED_DIR: join(root, "creds"),
    AGENT_LAUNCHER_HELPER_SOCKET: join(root, "helper.sock"),
    DC_LAUNCHER_CWD_ROOTS: "/tmp",
  }
}

function makeDeps(
  probeState: "alive" | "absent" | "wedged",
  startCalls: { count: number },
): HandleLaunchDeps {
  const entry = { agentId, invocationId: "inv-abc", unit: `dc-agent@${agentId}.service` }
  return {
    probeSocket: async () =>
      probeState === "alive"
        ? { state: "alive", info: { agentId } }
        : probeState === "wedged"
          ? { state: "wedged" }
          : { state: "absent" },
    callHelper: async (_socket, req) => {
      if (req.action === "start") {
        startCalls.count++
        return { ok: true, invocationId: "inv-abc" }
      }
      return { ok: true, invocationId: "inv-abc" }
    },
    waitForSidecar: async () => true,
    ownershipDeps: (_env) => ({
      stateDir: "/tmp",
      readEntry: () => (probeState === "alive" ? entry : undefined),
      showUnit: () => ({
        status: 0,
        stdout: "ActiveState=active\nInvocationID=inv-abc\n",
      }),
    }),
  }
}

describe("handleLaunch", () => {
  it("uses routeLaunchAfterProbe — wedged returns failed without start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const res = await handleLaunch(baseReq, env(root), makeDeps("wedged", starts))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain("bound but not responding")
    expect(starts.count).toBe(0)
  })

  it("attachOnly + absent → gone without start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const res = await handleLaunch(
      { ...baseReq, intent: "attachOnly" },
      env(root),
      makeDeps("absent", starts),
    )
    expect(res).toEqual({ ok: true, outcome: "gone" })
    expect(starts.count).toBe(0)
  })

  it("alive without registry → ok:false without start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const deps = makeDeps("alive", starts)
    deps.ownershipDeps = (_env) => ({
      stateDir: "/tmp",
      readEntry: () => undefined,
      showUnit: () => ({ status: 0, stdout: "" }),
    })
    const res = await handleLaunch(baseReq, env(root), deps)
    expect(res).toEqual({ ok: false, error: "socket present without launcher ownership" })
    expect(starts.count).toBe(0)
  })

  it("negative control: omitting routeLaunchAfterProbe allows launch on wedged", () => {
    const probe = { state: "wedged" as const }
    const bypassWouldLaunch = decideAfterProbe(probe, undefined).action === "launch"
    expect(bypassWouldLaunch).toBe(false)
    const routed = routeLaunchAfterProbe(probe, undefined, {
      attached: () => ({ ok: true as const, outcome: "attached" as const }),
      gone: () => ({ ok: true as const, outcome: "gone" as const }),
      failed: (reason) => ({ ok: false as const, error: reason }),
      launch: () => ({ stop: false }),
    })
    expect(routed.stop).toBe(true)
    if (routed.stop) expect(routed.value.ok).toBe(false)
  })

  it("absent probe → launch path issues exactly one start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const res = await handleLaunch(baseReq, env(root), makeDeps("absent", starts))
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.outcome).toBe("launched")
    expect(starts.count).toBe(1)
  })

  it("alive + wrong unit → ok:false without start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const deps = makeDeps("alive", starts)
    deps.ownershipDeps = () => ({
      stateDir: "/tmp",
      readEntry: () => ({
        agentId,
        invocationId: "inv-abc",
        unit: "dc-agent@other.service",
      }),
      showUnit: () => ({
        status: 0,
        stdout: "ActiveState=active\nInvocationID=inv-abc\n",
      }),
    })
    const res = await handleLaunch(baseReq, env(root), deps)
    expect(res.ok).toBe(false)
    expect(starts.count).toBe(0)
  })

  it("alive + InvocationID mismatch → ok:false without start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const deps = makeDeps("alive", starts)
    deps.ownershipDeps = () => ({
      stateDir: "/tmp",
      readEntry: () => ({
        agentId,
        invocationId: "inv-abc",
        unit: `dc-agent@${agentId}.service`,
      }),
      showUnit: () => ({
        status: 0,
        stdout: "ActiveState=active\nInvocationID=wrong\n",
      }),
    })
    const res = await handleLaunch(baseReq, env(root), deps)
    expect(res).toEqual({ ok: false, error: "socket unit ownership could not be verified" })
    expect(starts.count).toBe(0)
  })

  it("alive + inactive unit → ok:false without start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const starts = { count: 0 }
    const deps = makeDeps("alive", starts)
    deps.ownershipDeps = () => ({
      stateDir: "/tmp",
      readEntry: () => ({
        agentId,
        invocationId: "inv-abc",
        unit: `dc-agent@${agentId}.service`,
      }),
      showUnit: () => ({
        status: 0,
        stdout: "ActiveState=inactive\nInvocationID=inv-abc\n",
      }),
    })
    const res = await handleLaunch(baseReq, env(root), deps)
    expect(res.ok).toBe(false)
    expect(starts.count).toBe(0)
  })

  it("forwards helper error text to client", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-hlaunch-"))
    const deps = makeDeps("absent", { count: 0 })
    deps.callHelper = async () => ({ ok: false, error: "dummy-unique-start-failure-xyzzy" })
    const res = await handleLaunch(baseReq, env(root), deps)
    expect(res).toEqual({ ok: false, error: "dummy-unique-start-failure-xyzzy" })
  })
})

import { mkdtempSync } from "node:fs"
import type { Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as launchOrchestration from "../src/client/launch-orchestration.js"
import { callLauncher } from "../src/client/platform/launcher-rpc.js"
import { runLauncherService } from "../src/host/bin/agent-launcher-service.js"
import type { HandleLaunchDeps } from "../src/host/launcher-handle-launch.js"

const agentId = "00000000-0000-4000-8000-000000000011"

function launcherEnv(root: string): NodeJS.ProcessEnv {
  return {
    DC_DEPLOYMENT_DIR: join(root, "acp"),
    DC_LAUNCHER_STATE_DIR: join(root, "state"),
    DC_LAUNCHER_CRED_DIR: join(root, "creds"),
    AGENT_LAUNCHER_HELPER_SOCKET: join(root, "helper.sock"),
    DC_LAUNCHER_CWD_ROOTS: "/tmp",
  }
}

function launchDeps(starts: { count: number }): HandleLaunchDeps {
  let socketAlive = false
  const entry = { agentId, invocationId: "inv-par", unit: `dc-agent@${agentId}.service` }
  return {
    probeSocket: async () =>
      socketAlive ? { state: "alive", info: { agentId } } : { state: "absent" },
    callHelper: async (_socket, req) => {
      if (req.action === "start") {
        starts.count++
        socketAlive = true
        return { ok: true, invocationId: "inv-par" }
      }
      return { ok: true, invocationId: "inv-par" }
    },
    waitForSidecar: async () => true,
    ownershipDeps: (_env) => ({
      stateDir: "/tmp",
      readEntry: () => entry,
      showUnit: () => ({
        status: 0,
        stdout: "ActiveState=active\nInvocationID=inv-par\n",
      }),
    }),
  }
}

describe("runLauncherService — parallel launch RPC", () => {
  const servers: Server[] = []
  const routeSpy = vi.spyOn(launchOrchestration, "routeLaunchAfterProbe")

  afterEach(async () => {
    routeSpy.mockClear()
    await Promise.all(
      servers.splice(0).map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve())
          }),
      ),
    )
  })

  it("two launch RPCs through the real service queue → one helper start", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-lsvc-par-"))
    const controlSocket = join(root, "control.sock")
    const starts = { count: 0 }
    const server = await runLauncherService(controlSocket, launcherEnv(root), {
      launchDeps: launchDeps(starts),
    })
    servers.push(server)

    const launchBody = {
      op: "launch" as const,
      agentId,
      cliKind: "cursor",
      cwd: "/tmp",
      modelOverride: null,
    }
    const [r1, r2] = await Promise.all([
      callLauncher(controlSocket, launchBody),
      callLauncher(controlSocket, launchBody),
    ])

    expect(starts.count).toBe(1)
    expect(r1.ok).toBe(true)
    if (r1.ok) expect(r1.outcome).toBe("launched")
    expect(r2.ok).toBe(true)
    if (r2.ok) expect(r2.outcome).toBe("attached")
    expect(routeSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it("negative control: service launch path must invoke shared route", async () => {
    const root = mkdtempSync(join(tmpdir(), "dc-lsvc-par-"))
    const controlSocket = join(root, "neg.sock")
    const before = routeSpy.mock.calls.length
    const server = await runLauncherService(controlSocket, launcherEnv(root), {
      launchDeps: launchDeps({ count: 0 }),
    })
    servers.push(server)
    await callLauncher(controlSocket, {
      op: "launch",
      agentId,
      cliKind: "cursor",
      cwd: "/tmp",
      modelOverride: null,
    })
    expect(routeSpy.mock.calls.length).toBeGreaterThan(before)
  })
})

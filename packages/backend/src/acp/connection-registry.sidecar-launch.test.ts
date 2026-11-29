/**
 * connection-registry.sidecar-launch.test.ts — sidecar connect holds pending;
 * a second connect on the same agentId is rejected; launchOrAttachAgent runs once.
 */
import * as os from "node:os"
import type { ProviderConnection } from "@drive-coding/provider/connection"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createConnectionRegistry } from "./connection-registry.js"

type LaunchResult = {
  kind: "attached"
  socket: string
  probe: { state: "alive"; info: { pid: number } }
}

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function launchStartedBarrier(): { started: Promise<void>; markStarted: () => void } {
  let mark!: () => void
  const started = new Promise<void>((resolve) => {
    mark = resolve
  })
  return { started, markStarted: () => mark() }
}

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  connectSidecar: vi.fn(),
}))

vi.mock("@drive-coding/agent-runtime/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@drive-coding/agent-runtime/client")>()
  return { ...actual, launchOrAttachAgent: mocks.launch }
})
vi.mock("@drive-coding/agent-runtime/sockets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@drive-coding/agent-runtime/sockets")>()
  return {
    ...actual,
    ensureDeploymentDir: (dir: string) => dir,
    socketDirForEnv: () => "/tmp/dc-acp",
  }
})
vi.mock("@drive-coding/provider/config", () => ({ loadCliSpecsOverride: () => ({}) }))
vi.mock("@drive-coding/provider/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@drive-coding/provider/connection")>()
  return { ...actual, connectSidecar: mocks.connectSidecar }
})

const defaultLaunchResult: LaunchResult = {
  kind: "attached",
  socket: "/tmp/dc-acp/agent.sock",
  probe: { state: "alive", info: { pid: 99 } },
}

function connStub(): ProviderConnection & { close: ReturnType<typeof vi.fn> } {
  return {
    wire: { onLine: () => () => {}, write: () => true },
    capabilities: {
      mcp: false,
      compact: false,
      commands: false,
      usage: false,
      configOptions: false,
      rename: false,
      thinkingTokens: false,
      image: false,
      systemPrompt: "unsupported",
    },
    onFrame: () => () => {},
    turn: { isBusy: () => false, lastActivityAt: () => null, onChange: () => () => {} },
    onCrash: () => () => {},
    close: vi.fn(async () => {}),
    ext: undefined,
    pid: 42,
  }
}

describe("connection-registry — sidecar launch dedup", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    mocks.connectSidecar.mockReset()
  })

  it("rejects a second connect while launchOrAttachAgent is in flight; start once", async () => {
    vi.stubEnv("AGENT_SIDECAR", "cursor")
    mocks.connectSidecar.mockResolvedValue(connStub())
    const held = createDeferred<LaunchResult>()
    const launchStarted = launchStartedBarrier()
    mocks.launch.mockImplementation(() => {
      launchStarted.markStarted()
      return held.promise
    })

    const reg = createConnectionRegistry()
    const cwd = os.tmpdir()
    const agentId = "sidecar-par-1"

    try {
      const first = reg.connect(agentId, "cursor", { cwd })
      await launchStarted.started
      expect(mocks.launch).toHaveBeenCalledOnce()

      await expect(reg.connect(agentId, "cursor", { cwd })).rejects.toThrow(/already connecting/)
      expect(mocks.launch).toHaveBeenCalledOnce()

      held.resolve(defaultLaunchResult)
      const conn = await first
      await conn.close()
      await reg.close(agentId)
    } finally {
      launchStarted.markStarted()
      held.resolve(defaultLaunchResult)
    }
  })
})
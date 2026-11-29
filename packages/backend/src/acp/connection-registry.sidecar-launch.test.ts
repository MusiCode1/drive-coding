/**
 * connection-registry.sidecar-launch.test.ts — sidecar connect holds pending;
 * a second connect on the same agentId is rejected; launchOrAttachAgent runs once.
 */
import * as os from "node:os"
import type { ProviderConnection } from "@drive-coding/provider/connection"
import { afterEach, describe, expect, it, vi } from "vitest"

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
}))

let launchDeferred: Deferred<{
  kind: "attached"
  socket: string
  probe: { state: "alive"; info: { pid: number } }
}> | null = null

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
  return {
    ...actual,
    connectSidecar: vi.fn(
      async (): Promise<ProviderConnection> => ({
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
      }),
    ),
  }
})

function stubLaunchDeferred() {
  launchDeferred = createDeferred()
  mocks.launch.mockImplementation(() => {
    if (!launchDeferred) throw new Error("test setup: launchDeferred")
    return launchDeferred.promise
  })
}

describe("connection-registry — sidecar launch dedup", () => {
  afterEach(() => {
    launchDeferred = null
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it("rejects a second connect while launchOrAttachAgent is in flight; start once", async () => {
    vi.stubEnv("AGENT_SIDECAR", "cursor")
    stubLaunchDeferred()
    const { createConnectionRegistry } = await import("./connection-registry.js")
    const reg = createConnectionRegistry()
    const cwd = os.tmpdir()

    const first = reg.connect("sidecar-par-1", "cursor", { cwd })
    await Promise.resolve()
    expect(mocks.launch).toHaveBeenCalledOnce()

    await expect(reg.connect("sidecar-par-1", "cursor", { cwd })).rejects.toThrow(
      /already connecting/,
    )
    expect(mocks.launch).toHaveBeenCalledOnce()

    launchDeferred?.resolve({
      kind: "attached",
      socket: "/tmp/dc-acp/agent.sock",
      probe: { state: "alive", info: { pid: 99 } },
    })
    const conn = await first
    await conn.close()
    await reg.close("sidecar-par-1")
  })
})

import { afterEach, describe, expect, it } from "vitest"
import { setSelfBaseUrlForTests } from "../src/instances.js"
import {
  assertNoLoopbackInChildOutput,
  buildChildBaseEnvFromConfig,
  isSplitAgentDeployment,
  resolveChildAgentBaseUrl,
} from "../src/child-agent-base.js"

const urlConfig = { host: "127.0.0.1", port: 4000 }

describe("child-agent-base (split gates)", () => {
  afterEach(() => {
    setSelfBaseUrlForTests(undefined)
  })

  it("embedded mode allows loopback from listen URL", () => {
    setSelfBaseUrlForTests("http://127.0.0.1:4000")
    const base = resolveChildAgentBaseUrl(urlConfig, {})
    expect(base).toBe("http://127.0.0.1:4000")
  })

  it("split mode rejects missing AGENT_CHILD_BASE_URL", () => {
    expect(() =>
      resolveChildAgentBaseUrl(urlConfig, { AGENT_LAUNCHER_SOCKET: "/run/dc/ctl.sock" }),
    ).toThrow(/AGENT_CHILD_BASE_URL/)
  })

  it("split mode rejects loopback child base", () => {
    expect(() =>
      resolveChildAgentBaseUrl(urlConfig, {
        AGENT_LAUNCHER_SOCKET: "/run/dc/ctl.sock",
        AGENT_CHILD_BASE_URL: "http://127.0.0.1:4000",
      }),
    ).toThrow(/loopback/)
  })

  it("split mode accepts reachable explicit base", () => {
    const env = {
      AGENT_LAUNCHER_SOCKET: "/run/dc/ctl.sock",
      AGENT_CHILD_BASE_URL: "http://be.test:4000",
    }
    expect(isSplitAgentDeployment(env)).toBe(true)
    const envOut = buildChildBaseEnvFromConfig(urlConfig, env)
    expect(envOut.DRIVE_CODING_BASE).toBe("http://be.test:4000")
    expect(() => assertNoLoopbackInChildOutput(envOut.DC_BASE, "DC_BASE", env)).not.toThrow()
  })

  it("negative control: gate fails when loopback is injected into child output", () => {
    const env = {
      AGENT_LAUNCHER_SOCKET: "/run/dc/ctl.sock",
      AGENT_CHILD_BASE_URL: "http://be.test:4000",
    }
    expect(() =>
      assertNoLoopbackInChildOutput("http://localhost:4000/api/mcp", "mcp url", env),
    ).toThrow(/loopback/)
  })
})
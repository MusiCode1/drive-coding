import { afterEach, describe, expect, it, vi } from "vitest"
import {
  buildChildBaseEnvFromConfig,
  isSplitAgentDeployment,
  resolveChildAgentBaseUrl,
} from "../src/child-agent-base.js"
import { getSelfBaseUrl, setSelfBaseUrlForTests } from "../src/instances.js"

const urlConfig = { host: "127.0.0.1", port: 4000 }

describe("child-agent-base (split gates)", () => {
  afterEach(() => {
    setSelfBaseUrlForTests(undefined)
    vi.unstubAllEnvs()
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
    expect(envOut).toEqual({
      DRIVE_CODING_BASE: env.AGENT_CHILD_BASE_URL,
      DC_BASE: env.AGENT_CHILD_BASE_URL,
    })
    vi.stubEnv("AGENT_LAUNCHER_SOCKET", env.AGENT_LAUNCHER_SOCKET)
    vi.stubEnv("AGENT_CHILD_BASE_URL", env.AGENT_CHILD_BASE_URL)
    expect(getSelfBaseUrl()).toBe(env.AGENT_CHILD_BASE_URL)
  })

  it("rejects loopback in both env and MCP builders when configured", () => {
    const env = {
      AGENT_LAUNCHER_SOCKET: "/run/dc/ctl.sock",
      AGENT_CHILD_BASE_URL: "http://localhost:4000",
    }
    expect(() => buildChildBaseEnvFromConfig(urlConfig, env)).toThrow(/loopback/)
    vi.stubEnv("AGENT_LAUNCHER_SOCKET", env.AGENT_LAUNCHER_SOCKET)
    vi.stubEnv("AGENT_CHILD_BASE_URL", env.AGENT_CHILD_BASE_URL)
    expect(() => getSelfBaseUrl()).toThrow(/loopback/)
  })
})

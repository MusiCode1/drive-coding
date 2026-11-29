import { afterEach, describe, expect, it, vi } from "vitest"
import {
  deleteTerminalSession,
  getAgentTerminalState,
  openAgentTerminal,
  probeAgentTerminalEnabled,
} from "./terminal-api"

describe("terminal-api", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("probe returns false on 404", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    expect(await probeAgentTerminalEnabled("agent-z")).toBe(false)
  })

  it("probe returns true for running state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ state: "running", terminal: { id: "t1" } }),
      }),
    )
    expect(await probeAgentTerminalEnabled("agent-1")).toBe(true)
  })

  it("GET maps running state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          state: "running",
          terminal: { id: "t1", machine: "srv", cwd: "/work" },
        }),
      }),
    )
    const state = await getAgentTerminalState("agent-1")
    expect(state).toEqual({
      state: "running",
      terminal: { id: "t1", machine: "srv", cwd: "/work" },
    })
    expect(fetch).toHaveBeenCalledWith("/api/agents/agent-1/terminal", {
      signal: undefined,
    })
  })

  it("POST returns descriptor", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: "t9", machine: "m", cwd: "/x" }),
      }),
    )
    const d = await openAgentTerminal("a2")
    expect(d.id).toBe("t9")
    expect(fetch).toHaveBeenCalledWith(
      "/api/agents/a2/terminal",
      expect.objectContaining({ method: "POST" }),
    )
  })

  it("DELETE expects 204", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 204 }))
    await deleteTerminalSession("term-3")
    expect(fetch).toHaveBeenCalledWith(
      "/api/terminals/term-3",
      expect.objectContaining({ method: "DELETE" }),
    )
  })
})

import { beforeEach, describe, expect, it, vi } from "vitest"
import { TerminalPageVM } from "./terminal-page.svelte"

vi.mock("$lib/adapters/terminal-api", () => ({
  getAgentTerminalState: vi.fn(),
  openAgentTerminal: vi.fn(),
  deleteTerminalSession: vi.fn(),
}))

vi.mock("$lib/engines/terminal/session", () => ({
  createTerminalSessionEngine: () => ({
    mount: vi.fn(),
    focus: vi.fn(),
    disconnect: vi.fn(),
  }),
}))

import { getAgentTerminalState, openAgentTerminal } from "$lib/adapters/terminal-api"

describe("TerminalPageVM", () => {
  beforeEach(() => {
    vi.mocked(getAgentTerminalState).mockReset()
    vi.mocked(openAgentTerminal).mockReset()
  })

  it("auto-open on available when flagged", async () => {
    vi.mocked(getAgentTerminalState).mockResolvedValue({ state: "available" })
    vi.mocked(openAgentTerminal).mockResolvedValue({
      id: "t1",
      machine: "m",
      cwd: "/w",
    })
    const vm = new TerminalPageVM("agent-x", true)
    vm.bindMount({ replaceChildren: vi.fn() } as unknown as HTMLElement)
    await vm.bootstrap()
    expect(openAgentTerminal).toHaveBeenCalledWith("agent-x", expect.any(AbortSignal))
    expect(vm.descriptor?.id).toBe("t1")
    vm.dispose()
  })

  it("ended requires explicit open", async () => {
    vi.mocked(getAgentTerminalState).mockResolvedValue({ state: "ended" })
    const vm = new TerminalPageVM("agent-y", false)
    await vm.bootstrap()
    expect(vm.phase).toBe("ended")
    expect(openAgentTerminal).not.toHaveBeenCalled()
    vm.dispose()
  })
})

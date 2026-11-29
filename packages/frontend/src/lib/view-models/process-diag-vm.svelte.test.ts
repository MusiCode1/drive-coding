import type { DiagProcessesResponse } from "@drive-coding/core"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("$lib/adapters/system-api", () => ({
  getProcessDiag: vi.fn(),
}))

import { getProcessDiag } from "$lib/adapters/system-api"
import { ProcessDiagVM } from "./process-diag-vm.svelte"

const mockGet = getProcessDiag as ReturnType<typeof vi.fn>

const fakeDiag: DiagProcessesResponse = {
  sampledAt: Date.now(),
  backendSampledAt: Date.now(),
  source: "local",
  launcherAvailable: true,
  truncated: false,
  backend: { pid: 1, rss: { status: "ok", value: 100 }, cpu: { status: "ok", value: 0 } },
  agents: [],
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe("ProcessDiagVM", () => {
  it("coalesces parallel refresh into one flight", async () => {
    let resolves = 0
    mockGet.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolves++
          setTimeout(() => resolve(fakeDiag), 5)
        }),
    )
    const vm = new ProcessDiagVM()
    const a = vm.refresh()
    const b = vm.refresh()
    await Promise.all([a, b])
    expect(resolves).toBe(1)
    expect(vm.diag).toEqual(fakeDiag)
  })

  it("marks a failed refresh while retaining the previous sample until recovery", async () => {
    mockGet
      .mockResolvedValueOnce(fakeDiag)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(fakeDiag)
    const vm = new ProcessDiagVM()
    await vm.refresh()
    await vm.refresh()
    expect(vm.refreshFailed).toBe(true)
    expect(vm.diag).toEqual(fakeDiag)
    await vm.refresh()
    expect(vm.refreshFailed).toBe(false)
  })

  it("maps agent blocks by id", async () => {
    const withAgent: DiagProcessesResponse = {
      ...fakeDiag,
      agents: [
        {
          agentId: "a1",
          providerStatus: "ok",
          processes: [],
          truncated: false,
        },
      ],
    }
    mockGet.mockResolvedValue(withAgent)
    const vm = new ProcessDiagVM()
    await vm.refresh()
    expect(vm.blockFor("a1")?.agentId).toBe("a1")
    expect(vm.blockFor("missing")).toBeUndefined()
  })
})

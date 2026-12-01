/** @vitest-environment jsdom */
import { flushSync } from "svelte"
import { expect, it, vi } from "vitest"
import { WakeWordVM } from "./wake-word.svelte.js"

vi.mock("$lib/context", () => ({ getSettings: () => ({ inputDeviceId: null }) }))
vi.mock("onnxruntime-web", () => ({
  env: { wasm: {} },
  InferenceSession: { create: vi.fn(async () => ({ run: vi.fn() })) },
  Tensor: class {},
}))

it("a canceled capture cannot switch a newer wake-word attempt off", async () => {
  const first = Promise.withResolvers<MediaStream>()
  const second = Promise.withResolvers<MediaStream>()
  const getUserMedia = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const stoppedFirst = vi.fn()
  const stoppedSecond = vi.fn()
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } })
  let view!: WakeWordVM
  const dispose = $effect.root(() => {
    view = new WakeWordVM({ keywords: ["hey_jarvis"], baseAssetUrl: "/test/models" })
  })

  try {
    await view.load()
    flushSync(() => view.toggle())
    flushSync(() => view.toggle())
    flushSync(() => view.toggle())
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    first.resolve({ getTracks: () => [{ stop: stoppedFirst }] } as unknown as MediaStream)
    await vi.waitFor(() => expect(stoppedFirst).toHaveBeenCalledOnce())
    expect(view.mode).toBe("listening")
    expect(view.lastError).toBeNull()
    flushSync(() => view.toggle())
    second.resolve({ getTracks: () => [{ stop: stoppedSecond }] } as unknown as MediaStream)
    await vi.waitFor(() => expect(stoppedSecond).toHaveBeenCalledOnce())
  } finally {
    dispose()
    vi.unstubAllGlobals()
  }
})

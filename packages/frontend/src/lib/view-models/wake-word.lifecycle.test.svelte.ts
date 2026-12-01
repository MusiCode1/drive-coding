/** @vitest-environment jsdom */
import { flushSync } from "svelte"
import { expect, it, vi } from "vitest"
import { WakeWordVM } from "./wake-word.svelte.js"

const { infer } = vi.hoisted(() => ({ infer: vi.fn() }))
vi.mock("$lib/context", () => ({ getSettings: () => ({ inputDeviceId: null }) }))
vi.mock("onnxruntime-web/wasm", () => ({
  env: { wasm: {} },
  InferenceSession: { create: vi.fn(async () => ({ run: infer })) },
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

it("ignores an inference failure from a capture that has been replaced", async () => {
  const delayedInference = Promise.withResolvers<never>()
  infer.mockReset().mockReturnValueOnce(delayedInference.promise)
  const stoppedFirst = vi.fn()
  const stoppedSecond = vi.fn()
  const getUserMedia = vi
    .fn()
    .mockResolvedValueOnce({ getTracks: () => [{ stop: stoppedFirst }] })
    .mockResolvedValueOnce({ getTracks: () => [{ stop: stoppedSecond }] })
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } })
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running"
      audioWorklet = { addModule: async () => {} }
      createMediaStreamSource() {
        return { connect: vi.fn() }
      }
      createGain() {
        return { gain: { value: 0 }, connect: vi.fn() }
      }
      async close() {}
    },
  )
  const nodes: { port: { onmessage?: (event: { data: Float32Array }) => void } }[] = []
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = {}
      constructor() {
        nodes.push(this)
      }
      connect() {}
      disconnect() {}
    },
  )
  let view!: WakeWordVM
  const dispose = $effect.root(() => {
    view = new WakeWordVM({ keywords: ["hey_jarvis"], baseAssetUrl: "/test/models" })
  })

  try {
    await view.load()
    flushSync(() => view.toggle())
    await vi.waitFor(() => expect(nodes).toHaveLength(1))
    nodes[0]?.port.onmessage?.({ data: new Float32Array(1280) })
    await vi.waitFor(() => expect(infer).toHaveBeenCalledOnce())
    flushSync(() => view.toggle())
    flushSync(() => view.toggle())
    await vi.waitFor(() => expect(nodes).toHaveLength(2))
    expect(stoppedFirst).toHaveBeenCalledOnce()

    delayedInference.reject(new Error("Late inference failure"))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(view.mode).toBe("listening")
    expect(view.lastError).toBeNull()
    expect(stoppedSecond).not.toHaveBeenCalled()
  } finally {
    dispose()
    vi.unstubAllGlobals()
  }
})

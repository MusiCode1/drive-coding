import { afterEach, expect, it, vi } from "vitest"
import { MicFrames } from "./mic-frames.js"

const { openAudioStream } = vi.hoisted(() => ({ openAudioStream: vi.fn() }))
vi.mock("../adapters/audio-devices", () => ({ openAudioStream }))

function audio(missingModule: Promise<void>) {
  const stop = vi.fn()
  const close = vi.fn(async () => {})
  const addModule = vi.fn(() => missingModule)
  openAudioStream.mockResolvedValue({ stream: { getTracks: () => [{ stop }] } })
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running"
      audioWorklet = { addModule }
      close = close
      createMediaStreamSource() {
        return {}
      }
    },
  )
  return { stop, close, addModule }
}

afterEach(() => vi.unstubAllGlobals())

it("stops the owned track and closes its context if loading the worklet fails", async () => {
  const { stop, close, addModule } = audio(Promise.reject(new Error("worklet unavailable")))
  const mic = new MicFrames()
  await expect(mic.start()).rejects.toThrow("worklet unavailable")
  expect(addModule).toHaveBeenCalledWith("/worklets/pcm-capture.js")
  expect(stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it("releases capture while worklet loading is still pending", async () => {
  const module = Promise.withResolvers<void>()
  const { stop, close, addModule } = audio(module.promise)
  const mic = new MicFrames()
  const start = mic.start()
  await vi.waitFor(() => expect(addModule).toHaveBeenCalledOnce())
  try {
    await mic.stop()
    expect(stop).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    module.resolve()
    await expect(start).rejects.toMatchObject({ name: "AbortError" })
  }
})

import { openAudioStream } from "../adapters/audio-devices.js"

type CaptureOptions = {
  deviceId?: string | null
  sampleRate: number
  frameSize: number
  signal: AbortSignal
  gain?: number
  onFrame(frame: Float32Array): void
}

export type PcmCapture = {
  readonly sampleRate: number
  setGain(value: number): void
  stop(): Promise<void>
}

/** Owns the microphone and the audio graph from acquisition through cancellation or Stop. */
export async function openPcmCapture(options: CaptureOptions): Promise<PcmCapture> {
  const { signal, onFrame } = options
  signal.throwIfAborted()
  const { stream } = await openAudioStream(options.deviceId ?? null, signal)
  let context: AudioContext | undefined
  let processor: AudioWorkletNode | undefined
  let closing: Promise<void> | undefined
  const stop = (): Promise<void> => {
    if (closing) return closing
    signal.removeEventListener("abort", abort)
    for (const track of stream.getTracks()) track.stop()
    if (processor) {
      processor.port.onmessage = null
      processor.disconnect()
    }
    closing = context && context.state !== "closed" ? context.close() : Promise.resolve()
    return closing
  }
  const abort = () => void stop().catch(() => {})
  signal.addEventListener("abort", abort, { once: true })

  try {
    signal.throwIfAborted()
    const ctx = new AudioContext({ sampleRate: options.sampleRate })
    context = ctx
    // Load the worklet from the same origin. The Android document disallows blob scripts.
    await ctx.audioWorklet.addModule("/worklets/pcm-capture.js")
    signal.throwIfAborted()

    const source = ctx.createMediaStreamSource(stream)
    const gain = ctx.createGain()
    const node = new AudioWorkletNode(ctx, "pcm-capture", {
      processorOptions: { frameSize: options.frameSize },
    })
    processor = node
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (data) onFrame(data)
    }
    if (options.gain !== undefined) {
      gain.gain.value = options.gain
      source.connect(gain)
      gain.connect(node)
      node.connect(ctx.destination)
    } else {
      // Keep Live's graph running while muting its local monitoring path.
      gain.gain.value = 0
      source.connect(node)
      node.connect(gain)
      gain.connect(ctx.destination)
    }

    return {
      sampleRate: ctx.sampleRate,
      setGain: (value) => {
        gain.gain.value = value
      },
      stop,
    }
  } catch (error) {
    await stop().catch(() => {})
    throw error
  }
}

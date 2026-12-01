class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { frameSize } }) {
    super()
    this.frame = new Float32Array(frameSize)
    this.offset = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (const sample of channel) {
      this.frame[this.offset++] = sample
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame)
        this.offset = 0
      }
    }
    return true
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor)

import { TERMINAL_MAX_QUEUED_BYTES, TERMINAL_OUTPUT_WINDOW_BYTES } from "./constants.js"

export class TerminalOutput {
  #queue: Uint8Array[] = []
  #queuedBytes = 0
  #inFlightBytes = 0

  get queuedBytes(): number {
    return this.#queuedBytes
  }

  enqueue(data: Uint8Array): boolean {
    if (data.byteLength === 0) return true
    if (this.#queuedBytes + data.byteLength > TERMINAL_MAX_QUEUED_BYTES) return false
    for (let offset = 0; offset < data.byteLength; offset += TERMINAL_OUTPUT_WINDOW_BYTES) {
      this.#queue.push(
        Uint8Array.from(data.subarray(offset, offset + TERMINAL_OUTPUT_WINDOW_BYTES)),
      )
    }
    this.#queuedBytes += data.byteLength
    return true
  }

  flush(bufferedAmount: () => number, send: (chunk: Uint8Array) => void): void {
    while (this.#queue.length > 0) {
      const chunk = this.#queue[0]
      if (!chunk) break
      const bytes = chunk.byteLength
      if (this.#inFlightBytes + bytes > TERMINAL_OUTPUT_WINDOW_BYTES) return
      if (bufferedAmount() + bytes > TERMINAL_OUTPUT_WINDOW_BYTES) return
      this.#queue.shift()
      this.#queuedBytes -= bytes
      this.#inFlightBytes += bytes
      send(chunk)
    }
  }

  acknowledge(bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.#inFlightBytes) return false
    this.#inFlightBytes -= bytes
    return true
  }
}

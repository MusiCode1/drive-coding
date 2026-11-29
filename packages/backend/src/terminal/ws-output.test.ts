import { describe, expect, it } from "vitest"
import { TERMINAL_MAX_QUEUED_BYTES, TERMINAL_OUTPUT_WINDOW_BYTES } from "./constants.js"
import { TerminalOutput } from "./ws-output.js"

describe("terminal output queue", () => {
  it("bounds both retained and sent bytes and resumes in order after renderer acknowledgement", () => {
    const output = new TerminalOutput()
    const sent: Uint8Array[] = []
    const flush = (buffered = 0) =>
      output.flush(
        () => buffered,
        (chunk) => sent.push(chunk),
      )
    const first = new Uint8Array(TERMINAL_OUTPUT_WINDOW_BYTES)
    first[0] = 1

    expect(output.enqueue(first)).toBe(true)
    flush(1)
    expect(sent).toHaveLength(0)
    flush()
    expect(sent.map((b) => b[0])).toEqual([1])

    const queued = new Uint8Array(TERMINAL_MAX_QUEUED_BYTES)
    queued[0] = 2
    expect(output.enqueue(queued)).toBe(true)
    queued[0] = 3
    expect(output.enqueue(Uint8Array.of(4))).toBe(false)
    expect(output.acknowledge(first.byteLength + 1)).toBe(false)
    flush()
    expect(sent.map((b) => b[0])).toEqual([1])

    expect(output.acknowledge(first.byteLength)).toBe(true)
    flush()
    expect(sent.map((b) => b[0])).toEqual([1, 2])
  })
})

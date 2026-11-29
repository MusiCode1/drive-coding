import { Buffer } from "node:buffer"
import { describe, expect, it } from "vitest"
import { parseTerminalWsControl } from "./ws-control.js"

describe("parseTerminalWsControl", () => {
  it("parses input from UTF-8 Buffer (isBinary=false)", () => {
    const raw = Buffer.from(JSON.stringify({ type: "input", data: "\u0003" }), "utf8")
    expect(parseTerminalWsControl(raw)).toEqual({ type: "input", data: "\u0003" })
  })

  it("parses ack from string", () => {
    expect(parseTerminalWsControl(JSON.stringify({ type: "ack", bytes: 42 }))).toEqual({
      type: "ack",
      bytes: 42,
    })
  })
})

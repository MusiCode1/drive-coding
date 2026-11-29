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

  it("accepts valid terminal dimensions and rejects invalid or fractional dimensions", () => {
    const resize = (cols: number, rows: number) =>
      parseTerminalWsControl(JSON.stringify({ type: "resize", cols, rows }))
    expect(resize(80, 24)).toEqual({ type: "resize", cols: 80, rows: 24 })
    expect(resize(0, 24)).toBeUndefined()
    expect(resize(80, 301)).toBeUndefined()
    expect(resize(80.5, 24)).toBeUndefined()
  })
})

import { describe, expect, it } from "vitest"
import {
  cpuPercentFromDelta,
  parseProcStatLine,
  parseVmRssBytesFromStatus,
} from "./proc-parse.js"

describe("parseProcStatLine", () => {
  it("parses comm with parentheses", () => {
    const line =
      "42 (my (proc)) S 1 2 3 4 5 6 7 8 9 0 100 200 0 0 20 0 5 0 12345 0 0 0"
    const stat = parseProcStatLine(line)
    expect(stat?.comm).toBe("my (proc)")
    expect(stat?.pid).toBe(42)
    expect(stat?.starttime).toBe(12345)
  })
})

describe("parseVmRssBytesFromStatus", () => {
  it("converts kB to bytes and keeps zero", () => {
    expect(parseVmRssBytesFromStatus("VmRSS:\t0 kB\n")).toBe(0)
    expect(parseVmRssBytesFromStatus("VmRSS:       1024 kB\n")).toBe(1024 * 1024)
  })
})

describe("cpuPercentFromDelta", () => {
  it("returns 0 for no tick delta", () => {
    const t = { utime: 10, stime: 0, monoNs: 1_000_000_000n }
    expect(cpuPercentFromDelta(t, { ...t, monoNs: 2_000_000_000n }, 100)).toBe(0)
  })

  it("returns undefined for negative delta or zero time", () => {
    const prev = { utime: 10, stime: 0, monoNs: 2_000_000_000n }
    const next = { utime: 5, stime: 0, monoNs: 3_000_000_000n }
    expect(cpuPercentFromDelta(prev, next, 100)).toBeUndefined()
    expect(
      cpuPercentFromDelta(prev, { ...next, monoNs: prev.monoNs }, 100),
    ).toBeUndefined()
  })
})
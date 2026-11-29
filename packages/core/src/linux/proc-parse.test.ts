import { describe, expect, it } from "vitest"
import { cpuPercentFromDelta, parseProcStatLine, parseVmRssBytesFromStatus } from "./proc-parse.js"

describe("proc-parse", () => {
  it("parses stat line with spaces and embedded parentheses in comm", () => {
    const line = "12345 (my) (proc) S 100 0 0 0 -1 4194304 100 0 0 0 500 200 0 0 20 0 5 0 999 0"
    const p = parseProcStatLine(line)
    expect(p?.pid).toBe(12345)
    expect(p?.comm).toBe("my) (proc")
    expect(p?.ppid).toBe(100)
    expect(p?.utime).toBe(500)
    expect(p?.stime).toBe(200)
    expect(p?.starttime).toBe(999)
  })

  it("VmRSS zero is valid bytes", () => {
    expect(parseVmRssBytesFromStatus("VmRSS:\t0 kB\n")).toBe(0)
    expect(parseVmRssBytesFromStatus("VmRSS:\t128 kB\n")).toBe(128 * 1024)
  })

  it("cpu delta uses monotonic clock", () => {
    const prev = { utime: 100, stime: 50, monoNs: 0n }
    const next = { utime: 200, stime: 50, monoNs: 1_000_000_000n }
    expect(cpuPercentFromDelta(prev, next, 100)).toBe(100)
  })

  it("two samples with identical ticks measure zero percent", () => {
    expect(
      cpuPercentFromDelta(
        { utime: 0, stime: 0, monoNs: 0n },
        { utime: 0, stime: 0, monoNs: 1n },
        100,
      ),
    ).toBe(0)
  })
})

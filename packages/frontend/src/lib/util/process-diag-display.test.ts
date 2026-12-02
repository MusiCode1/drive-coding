import type { ProcessRow, ScalarMetric } from "@drive-coding/core"
import { describe, expect, it } from "vitest"
import {
  buildProcessTree,
  displayCpuMetric,
  displayRssMetric,
  formatRssBytes,
  isDiagSampleStale,
} from "./process-diag-display"

function metric(partial: Partial<ScalarMetric> & Pick<ScalarMetric, "status">): ScalarMetric {
  return { ...partial, status: partial.status }
}

function row(partial: Partial<ProcessRow> & Pick<ProcessRow, "pid" | "ppid">): ProcessRow {
  return {
    name: "proc",
    envLabel: "default",
    rss: metric({ status: "ok", value: 0 }),
    cpu: metric({ status: "ok", value: 0 }),
    ...partial,
    pid: partial.pid,
    ppid: partial.ppid,
  }
}

describe("buildProcessTree", () => {
  it("links parent only when ppid is in the same sample", () => {
    const processes = [
      row({ pid: 10, ppid: 0 }),
      row({ pid: 11, ppid: 10 }),
      row({ pid: 99, ppid: 50 }),
    ]
    const tree = buildProcessTree(processes)
    expect(tree).toHaveLength(2)
    expect(tree[0]?.row.pid).toBe(10)
    expect(tree[0]?.children[0]?.row.pid).toBe(11)
    expect(tree[1]?.row.pid).toBe(99)
    expect(tree[1]?.children).toHaveLength(0)
  })

  it("orders siblings by pid", () => {
    const processes = [
      row({ pid: 30, ppid: 0 }),
      row({ pid: 20, ppid: 0 }),
      row({ pid: 25, ppid: 20 }),
    ]
    const tree = buildProcessTree(processes)
    expect(tree.map((n) => n.row.pid)).toEqual([20, 30])
    expect(tree[0]?.children[0]?.row.pid).toBe(25)
  })
})

describe("metric display", () => {
  it("ok zero rss is shown as 0 B", () => {
    expect(displayRssMetric(metric({ status: "ok", value: 0 }))).toEqual({
      kind: "ok",
      text: "0 B",
    })
    expect(formatRssBytes(0)).toBe("0 B")
    expect(formatRssBytes(1572864)).toBe("1.5 MiB")
    expect(formatRssBytes(undefined)).toBeNull()
  })

  it("warming and unavailable cpu", () => {
    expect(displayCpuMetric(metric({ status: "warming" }))).toEqual({ kind: "warming" })
    expect(displayCpuMetric(metric({ status: "unavailable", reason: "timeout" }))).toEqual({
      kind: "unavailable",
      reasonKey: "processMetrics.reason.timeout",
    })
  })

  it("unavailable rss with limit reason", () => {
    expect(displayRssMetric(metric({ status: "unavailable", reason: "limit" }))).toEqual({
      kind: "unavailable",
      reasonKey: "processMetrics.reason.limit",
    })
  })

  it("truncated reason maps for cpu", () => {
    expect(displayCpuMetric(metric({ status: "unavailable", reason: "truncated" }))).toEqual({
      kind: "unavailable",
      reasonKey: "processMetrics.reason.truncated",
    })
  })
})

describe("isDiagSampleStale", () => {
  it("flags old samples beyond interval budget", () => {
    const now = 10_000
    const sampledAt = now - 5_000
    expect(isDiagSampleStale(sampledAt, now, 12_000)).toBe(false)
    expect(isDiagSampleStale(now - 20_000, now, 12_000)).toBe(true)
  })
})

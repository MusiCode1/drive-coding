import type { ProcessRow, ScalarMetric } from "@drive-coding/core"
import { describe, expect, it } from "vitest"
import {
  buildProcessTree,
  displayCpuMetric,
  displayRssMetric,
  formatRssBytes,
  isAgentMetricsMissing,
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
})

describe("metric display", () => {
  it("ok zero rss is shown as 0 B", () => {
    expect(displayRssMetric(metric({ status: "ok", value: 0 }))).toEqual({
      kind: "ok",
      text: "0 B",
    })
    expect(formatRssBytes(0)).toBe("0 B")
  })
})

describe("isAgentMetricsMissing", () => {
  it("flags a listed agent absent from the diag payload after load", () => {
    const diag = {
      sampledAt: 1,
      backendSampledAt: 1,
      source: "local" as const,
      truncated: false,
      backend: { pid: 1, rss: { status: "ok" as const, value: 1 }, cpu: { status: "ok" as const, value: 0 } },
      agents: [
        {
          agentId: "a1",
          providerStatus: "ok" as const,
          processes: [],
          truncated: false,
        },
      ],
    }
    expect(isAgentMetricsMissing("a1", diag, true)).toBe(false)
    expect(isAgentMetricsMissing("a2", diag, true)).toBe(true)
    expect(isAgentMetricsMissing("a2", null, false)).toBe(false)
  })
})

describe("isDiagSampleStale", () => {
  it("flags old samples beyond interval budget", () => {
    const now = 10_000
    expect(isDiagSampleStale(now - 5_000, now, 12_000)).toBe(false)
    expect(isDiagSampleStale(now - 20_000, now, 12_000)).toBe(true)
  })
})
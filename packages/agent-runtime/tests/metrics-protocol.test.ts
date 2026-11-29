import { describe, expect, it } from "vitest"
import {
  METRICS_RESPONSE_BYTE_CAP,
  parseMetricsRequest,
  parseMetricsResponse,
} from "../src/client/metrics-protocol.js"

describe("metrics-protocol", () => {
  it("rejects unknown fields on metrics request", () => {
    expect(parseMetricsRequest({ op: "metrics", agentIds: [], pid: 1 })).toEqual({
      error: "unknown fields",
    })
  })

  it("caps response parse over wire limit", () => {
    const res = parseMetricsResponse('{"ok":true,"agents":[]}', METRICS_RESPONSE_BYTE_CAP + 1)
    expect(res).toEqual({ ok: false, error: "limit" })
  })

  it("accepts minimal ok response", () => {
    const res = parseMetricsResponse('{"ok":true,"sampledAt":1,"agents":[],"truncated":false}', 100)
    expect(res.ok).toBe(true)
  })
})

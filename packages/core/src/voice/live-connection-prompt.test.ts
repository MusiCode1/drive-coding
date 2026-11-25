import { describe, expect, it } from "vitest"
import { formatContextLostNotice } from "./live-connection-prompt"
import { LIVE_AGENT_DELIVERY_MARKER } from "./live-secretary-rules-prompt"

describe("formatContextLostNotice", () => {
  it("requests one spoken sentence about the renewed connection and lost context, without tools", () => {
    const notice = formatContextLostNotice()
    expect(notice).toContain("\u05D1\u05DE\u05E9\u05E4\u05D8 \u05D0\u05D7\u05D3")
    expect(notice).toContain(
      "\u05E9\u05D4\u05D7\u05D9\u05D1\u05D5\u05E8 \u05D7\u05D5\u05D3\u05E9 \u05D5\u05D4\u05D4\u05E7\u05E9\u05E8 \u05D4\u05E7\u05D5\u05D3\u05DD \u05D0\u05D1\u05D3",
    )
    expect(notice).toContain(
      "\u05D1\u05DC\u05D9 \u05DC\u05D4\u05E4\u05E2\u05D9\u05DC \u05E9\u05D5\u05DD \u05DB\u05DC\u05D9",
    )
    expect(notice).not.toContain(LIVE_AGENT_DELIVERY_MARKER)
  })
})

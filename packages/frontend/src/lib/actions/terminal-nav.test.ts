import { describe, expect, it } from "vitest"
import { safeChatBackHref, terminalPageHref } from "./terminal-nav"

describe("safeChatBackHref", () => {
  it("accepts chat paths", () => {
    expect(safeChatBackHref("/chat")).toBe("/chat")
    expect(safeChatBackHref("/chat/cursor/ses-1?sessionTransport=http")).toBe(
      "/chat/cursor/ses-1?sessionTransport=http",
    )
  })

  it("rejects external and malformed back values", () => {
    expect(safeChatBackHref("https://evil.example/chat")).toBe("/chat")
    expect(safeChatBackHref("//evil.example/chat")).toBe("/chat")
    expect(safeChatBackHref("javascript:alert(1)")).toBe("/chat")
    expect(safeChatBackHref("/terminal/agent-1")).toBe("/chat")
    expect(safeChatBackHref("/chat-settings")).toBe("/chat")
    expect(safeChatBackHref("/chat/../settings")).toBe("/chat")
    expect(safeChatBackHref(null)).toBe("/chat")
  })
})

describe("terminalPageHref", () => {
  it("sanitizes back query", () => {
    const href = terminalPageHref("a1", {
      autoOpen: true,
      back: "https://evil.example/chat",
    })
    expect(href).toContain("open=1")
    expect(href).toContain("back=%2Fchat")
    expect(href).not.toContain("evil")
  })
})

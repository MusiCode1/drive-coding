import {
  createInitialSessionState,
  reduce,
  resolveCanonicalKind,
  unclassifiedTool,
} from "@drive-coding/core/session"
import { describe, expect, it } from "vitest"
import { getDefaultToolCatalogsForTest, getToolCatalogRules } from "./tool-catalog.js"

describe("tool-catalog defaults", () => {
  it("loads codex, claude, and cursor catalogs with provenance", () => {
    const defaults = getDefaultToolCatalogsForTest()
    expect(Object.keys(defaults).sort()).toEqual(["claude", "codex", "cursor"])
    expect(defaults.codex?.verifiedAgainst.bridge).toBe("@agentclientprotocol/codex-acp")
    expect(defaults.claude?.verifiedAgainst.bridge).toBe("@agentclientprotocol/claude-agent-acp")
    expect(defaults.cursor?.verifiedAgainst.bridge).toBe("cursor-agent")
  })

  it("maps codex tools including real webSearch wire frames, guardian_assessment, mcp, and standard kinds", () => {
    const rules = getToolCatalogRules("codex")
    expect(rules).toBeDefined()
    expect(
      resolveCanonicalKind({ toolCallId: "guardian_assessment:1", kind: "think" }, rules),
    ).toBe("guardian_review")

    const s0 = createInitialSessionState({ sessionId: "s1" })
    const { state: s1 } = reduce(
      s0,
      {
        sessionUpdate: "tool_call",
        toolCallId: "web-1",
        kind: "search",
        title: "Web search: acp protocol",
        rawInput: { type: "webSearch", id: "web-1", query: "acp protocol", action: null },
        status: "in_progress",
      },
      { toolCatalog: rules },
    )
    const { state: s2 } = reduce(
      s1,
      {
        sessionUpdate: "tool_call",
        toolCallId: "web-2",
        kind: "search",
        title: "Open page: https://example.com/acp",
        status: "completed",
      },
      { toolCatalog: rules },
    )
    const { state: s3 } = reduce(
      s2,
      {
        sessionUpdate: "tool_call",
        toolCallId: "local-search-1",
        kind: "search",
        title: "Search 'foo' in src/",
        status: "completed",
      },
      { toolCatalog: rules },
    )
    expect(s3.messages[0]?.role === "tool" && s3.messages[0].toolCall.canonicalKind).toBe(
      "web_search",
    )
    expect(s3.messages[1]?.role === "tool" && s3.messages[1].toolCall.canonicalKind).toBe(
      "web_search",
    )
    expect(s3.messages[2]?.role === "tool" && s3.messages[2].toolCall.canonicalKind).toBe("search")

    expect(
      resolveCanonicalKind({ toolCallId: "c2", title: "Tool: github/list_issues" }, rules),
    ).toBe("mcp")
    expect(resolveCanonicalKind({ toolCallId: "c3", kind: "execute" }, rules)).toBe("execute")
  })

  it("maps claude tools including Task/Agent subagent, Bash, Read, Edit, WebSearch, mcp__", () => {
    const rules = getToolCatalogRules("claude")
    expect(rules).toBeDefined()
    expect(resolveCanonicalKind({ toolCallId: "c1", title: "Task" }, rules)).toBe("subagent")
    expect(resolveCanonicalKind({ toolCallId: "c2", title: "Bash" }, rules)).toBe("execute")
    expect(resolveCanonicalKind({ toolCallId: "c3", title: "Read" }, rules)).toBe("read")
    expect(resolveCanonicalKind({ toolCallId: "c4", title: "Edit" }, rules)).toBe("edit")
    expect(resolveCanonicalKind({ toolCallId: "c5", title: "WebSearch" }, rules)).toBe("web_search")
    expect(
      resolveCanonicalKind({ toolCallId: "c6", title: "mcp__context7__query-docs" }, rules),
    ).toBe("mcp")
  })

  it("maps cursor tools and falls back fail-open to generic on unknown tools", () => {
    const rules = getToolCatalogRules("cursor")
    if (!rules) throw new Error("expected cursor rules")
    expect(resolveCanonicalKind({ toolCallId: "c1", title: "run_terminal_cmd" }, rules)).toBe(
      "execute",
    )
    expect(resolveCanonicalKind({ toolCallId: "c2", title: "read_file" }, rules)).toBe("read")
    expect(resolveCanonicalKind({ toolCallId: "c3", title: "unknown_custom_tool" }, rules)).toBe(
      "generic",
    )
    expect(
      unclassifiedTool(rules, {
        sessionUpdate: "tool_call",
        toolCallId: "c3",
        title: "unknown_custom_tool",
      }),
    ).toBe("unknown_custom_tool")
  })

  it("returns undefined for unknown CLI kinds and resolves unknown tools fail-open to generic", () => {
    const rules = getToolCatalogRules("nonexistent-cli")
    expect(rules).toBeUndefined()
    expect(resolveCanonicalKind({ toolCallId: "c1", name: "anything" }, rules)).toBe("generic")
  })
})

import { resolveCanonicalKind, unclassifiedTool } from "@drive-coding/core/session"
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

  it("maps codex tools including guardian_assessment, web_search, mcp, and standard kinds", () => {
    const rules = getToolCatalogRules("codex")
    expect(rules).toBeDefined()
    expect(
      resolveCanonicalKind({ toolCallId: "guardian_assessment:1", kind: "other" }, rules),
    ).toBe("guardian_review")
    expect(resolveCanonicalKind({ toolCallId: "c1", name: "web_search" }, rules)).toBe("web_search")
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
    expect(rules).toBeDefined()
    expect(resolveCanonicalKind({ toolCallId: "c1", title: "run_terminal_cmd" }, rules)).toBe(
      "execute",
    )
    expect(resolveCanonicalKind({ toolCallId: "c2", title: "read_file" }, rules)).toBe("read")
    expect(resolveCanonicalKind({ toolCallId: "c3", title: "unknown_custom_tool" }, rules)).toBe(
      "generic",
    )
    expect(
      unclassifiedTool(rules!, {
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

import { describe, expect, it } from "vitest"
import {
  isCanonicalToolKind,
  resolveCanonicalKind,
  type ToolCatalogRules,
  unclassifiedTool,
} from "./canonical-tool"
import { reduce } from "./reduce"
import { createInitialSessionState } from "./types"

describe("canonical-tool", () => {
  const catalog: ToolCatalogRules = {
    rules: [
      { match: { toolCallIdPrefix: "guardian_assessment:" }, canonicalKind: "guardian_review" },
      { match: { name: "web_search" }, canonicalKind: "web_search" },
      { match: { kind: "read" }, canonicalKind: "read" },
      { match: { titlePrefix: "MCP:" }, canonicalKind: "mcp" },
    ],
  }

  it("validates canonical tool kinds", () => {
    expect(isCanonicalToolKind("guardian_review")).toBe(true)
    expect(isCanonicalToolKind("web_search")).toBe(true)
    expect(isCanonicalToolKind("other")).toBe(false)
  })

  it("resolves matching rules and falls back to standard kind or generic", () => {
    expect(
      resolveCanonicalKind({ toolCallId: "guardian_assessment:1", name: "other" }, catalog),
    ).toBe("guardian_review")
    expect(resolveCanonicalKind({ toolCallId: "c1", name: "web_search" }, catalog)).toBe(
      "web_search",
    )
    expect(
      resolveCanonicalKind({ toolCallId: "c2", name: "m", title: "MCP: github" }, catalog),
    ).toBe("mcp")
    expect(
      resolveCanonicalKind({ toolCallId: "c3", name: "mystery", kind: "other" }, catalog),
    ).toBe("generic")
  })

  it("detects unclassified tools and ignores classified ones or non-tool updates", () => {
    expect(
      unclassifiedTool(catalog, {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        kind: "read",
      }),
    ).toBeUndefined()
    expect(
      unclassifiedTool(catalog, {
        sessionUpdate: "tool_call",
        toolCallId: "c2",
        title: "custom_mystery_tool",
      }),
    ).toBe("custom_mystery_tool")
    expect(
      unclassifiedTool(catalog, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "hi" },
      }),
    ).toBeUndefined()
  })
})

describe("reduce — canonicalKind and rawInput null preservation", () => {
  const catalog: ToolCatalogRules = {
    rules: [
      { match: { toolCallIdPrefix: "guardian_assessment:" }, canonicalKind: "guardian_review" },
      { match: { title: "Bash" }, canonicalKind: "execute" },
    ],
  }

  it("sets canonicalKind via toolCatalog and falls back to generic on unknown tools", () => {
    const s0 = createInitialSessionState({ sessionId: "s1" })
    const { state: s1 } = reduce(
      s0,
      {
        sessionUpdate: "tool_call",
        toolCallId: "guardian_assessment:abc",
        kind: "other",
        status: "in_progress",
      },
      { toolCatalog: catalog },
    )
    const { state: s2 } = reduce(
      s1,
      {
        sessionUpdate: "tool_call",
        toolCallId: "unknown-1",
        kind: "other",
        title: "UnknownTool",
        status: "pending",
      },
      { toolCatalog: catalog },
    )
    const m0 = s2.messages[0]
    const m1 = s2.messages[1]
    expect(m0?.role === "tool" && m0.toolCall.canonicalKind).toBe("guardian_review")
    expect(m1?.role === "tool" && m1.toolCall.canonicalKind).toBe("generic")
  })

  it("does not overwrite existing args when tool_call_update has rawInput: null", () => {
    const s0 = createInitialSessionState({ sessionId: "s1" })
    const { state: s1 } = reduce(s0, {
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      kind: "execute",
      rawInput: { command: "ls -la" },
      status: "in_progress",
    })
    const { state: s2, patches } = reduce(s1, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      rawInput: null,
      status: "completed",
      rawOutput: "ok",
    })
    const msg = s2.messages[0]
    expect(msg?.role).toBe("tool")
    if (msg?.role === "tool") {
      expect(msg.toolCall.args).toEqual({ command: "ls -la" })
      expect(msg.toolCall.result).toBe("ok")
    }
    expect(patches[0]?.op).toBe("update-tool")
    if (patches[0]?.op === "update-tool") {
      expect(patches[0].toolCall.args).toBeUndefined()
    }
  })

  it("round-trips canonicalKind on add-message via patchToSessionUpdates", async () => {
    const { patchToSessionUpdates } = await import("./to-session-update")
    const s0 = createInitialSessionState({ sessionId: "s1" })
    const { state: s1, patches } = reduce(
      s0,
      {
        sessionUpdate: "tool_call",
        toolCallId: "guardian_assessment:r2",
        kind: "think",
        title: "Guardian Review",
        status: "in_progress",
      },
      {
        toolCatalog: {
          rules: [
            {
              match: { toolCallIdPrefix: "guardian_assessment:" },
              canonicalKind: "guardian_review",
            },
          ],
        },
      },
    )
    const patch = patches[0]
    if (!patch) throw new Error("expected patch")
    const updates = patchToSessionUpdates(s1, patch)
    const update = updates[0]
    if (!update) throw new Error("expected update")
    const { state: replayed } = reduce(createInitialSessionState({ sessionId: "s2" }), update)
    const msg = replayed.messages[0]
    expect(msg?.role === "tool" && msg.toolCall.canonicalKind).toBe("guardian_review")
  })
})

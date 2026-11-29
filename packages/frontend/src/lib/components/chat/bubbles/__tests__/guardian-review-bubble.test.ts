// @vitest-environment jsdom
import { flushSync, mount, unmount } from "svelte"
import { afterEach, describe, expect, it } from "vitest"
import type { ToolBubble as ToolBubbleType } from "$lib/types/bubble"
import GuardianReviewBubbleHarness from "./guardian-review-bubble-harness.svelte"

let target: HTMLDivElement | null = null
let app: object | null = null

afterEach(() => {
  if (app !== null) unmount(app)
  target?.remove()
  target = null
  app = null
})

function makeGuardianBubble(overrides?: Partial<ToolBubbleType["toolCall"]>): ToolBubbleType {
  return {
    id: "tb-guardian",
    kind: "tool",
    messageId: null,
    segments: [],
    createdAt: Date.now(),
    toolCall: {
      toolCallId: "guardian_assessment:1",
      name: "guardian_review",
      canonicalKind: "guardian_review",
      status: "completed",
      args: {
        action: { tool: "bash", command: "rm -rf /tmp/test" },
      },
      result: {
        reviewStatus: "approved",
        riskLevel: "low",
        userAuthorization: "high",
        rationale: "Safe cleanup inside temporary directory.",
      },
      ...overrides,
    },
  }
}

describe("GuardianReviewBubble", () => {
  it("renders title, verdict badge, risk badge, and expanded details", () => {
    target = document.createElement("div")
    document.body.appendChild(target)

    app = mount(GuardianReviewBubbleHarness, {
      target,
      props: {
        bubble: makeGuardianBubble(),
      },
    })
    flushSync()

    const text = target.textContent ?? ""
    expect(text).toContain("chat.tool.guardian.title")
    expect(text).toContain("chat.tool.guardian.status.approved")
    expect(text).toContain("chat.tool.guardian.risk.low")
    expect(text).toContain("chat.tool.guardian.authorization.high")
    expect(text).toContain("Safe cleanup inside temporary directory.")
    expect(text).toContain("rm -rf /tmp/test")
    expect(target.querySelector(".status-completed")).toBeTruthy()
    expect(target.querySelector(".verdict-approved")).toBeTruthy()
  })

  it("renders denied verdict and in_progress state cleanly", () => {
    target = document.createElement("div")
    document.body.appendChild(target)

    app = mount(GuardianReviewBubbleHarness, {
      target,
      props: {
        bubble: makeGuardianBubble({
          status: "failed",
          result: {
            reviewStatus: "denied",
            riskLevel: "high",
            rationale: "Destructive command outside workspace.",
          },
        }),
      },
    })
    flushSync()

    const text = target.textContent ?? ""
    expect(text).toContain("chat.tool.guardian.status.denied")
    expect(text).toContain("chat.tool.guardian.risk.high")
    expect(text).toContain("Destructive command outside workspace.")
    expect(target.querySelector(".status-failed")).toBeTruthy()
    expect(target.querySelector(".verdict-denied")).toBeTruthy()
  })
})

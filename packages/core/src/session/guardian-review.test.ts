import { describe, expect, it } from "vitest"
import { isGuardianReviewTool, parseGuardianReview } from "./guardian-review"

describe("isGuardianReviewTool", () => {
  it("detects guardian_assessment: toolCallId prefix", () => {
    expect(isGuardianReviewTool({ toolCallId: "guardian_assessment:req-1" })).toBe(true)
    expect(isGuardianReviewTool({ toolCallId: "call_123" })).toBe(false)
  })

  it("detects canonicalKind === 'guardian_review'", () => {
    expect(isGuardianReviewTool({ toolCallId: "other-id", canonicalKind: "guardian_review" })).toBe(
      true,
    )
  })
})

describe("parseGuardianReview", () => {
  it("returns undefined for non-guardian tools", () => {
    expect(
      parseGuardianReview({
        toolCallId: "call_1",
        args: {},
        status: "completed",
      }),
    ).toBeUndefined()
  })

  it("extracts fields from result and args", () => {
    const parsed = parseGuardianReview({
      toolCallId: "guardian_assessment:1",
      status: "completed",
      args: {
        action: { command: "rm -rf /tmp/foo" },
        riskLevel: "high",
      },
      result: {
        status: "approved",
        risk_level: "medium",
        user_authorization: "granted",
        rationale: "Path is inside /tmp and safe to remove.",
      },
    })
    expect(parsed).toEqual({
      reviewStatus: "approved",
      riskLevel: "medium",
      userAuthorization: "granted",
      rationale: "Path is inside /tmp and safe to remove.",
      action: { command: "rm -rf /tmp/foo" },
    })
  })

  it("normalizes denied and aborted statuses", () => {
    expect(
      parseGuardianReview({
        toolCallId: "guardian_assessment:2",
        status: "failed",
        args: {},
        result: { decision: "deny", reason: "Unsafe network call" },
      }),
    ).toEqual({
      reviewStatus: "denied",
      rationale: "Unsafe network call",
    })

    expect(
      parseGuardianReview({
        toolCallId: "guardian_assessment:3",
        status: "failed",
        args: {},
        result: { reviewStatus: "aborted" },
      }),
    ).toEqual({
      reviewStatus: "aborted",
    })
  })

  it("falls back to content text (JSON and key-value lines)", () => {
    const fromJsonContent = parseGuardianReview({
      toolCallId: "guardian_assessment:4",
      status: "completed",
      args: {},
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: JSON.stringify({
              review_status: "approved",
              risk_level: "low",
              user_authorization: "auto",
              rationale: "Read-only lookup",
              action: "cat README.md",
            }),
          },
        },
      ],
    })
    expect(fromJsonContent).toEqual({
      reviewStatus: "approved",
      riskLevel: "low",
      userAuthorization: "auto",
      rationale: "Read-only lookup",
      action: "cat README.md",
    })

    const fromLinesContent = parseGuardianReview({
      toolCallId: "guardian_assessment:5",
      status: "completed",
      args: {},
      content: [
        {
          type: "text",
          text: [
            "Status: denied",
            "Risk level: critical",
            "User authorization: required",
            "Rationale: Modifies system files",
            "Action: write /etc/hosts",
          ].join("\n"),
        },
      ],
    })
    expect(fromLinesContent).toEqual({
      reviewStatus: "denied",
      riskLevel: "critical",
      userAuthorization: "required",
      rationale: "Modifies system files",
      action: "write /etc/hosts",
    })
  })

  it("reports in_progress when toolCall is still running without a decision", () => {
    expect(
      parseGuardianReview({
        toolCallId: "guardian_assessment:6",
        status: "in_progress",
        args: { action: "git push" },
      }),
    ).toEqual({
      reviewStatus: "in_progress",
      action: "git push",
    })
  })
})

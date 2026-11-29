/**
 * guardian-review.ts — Pure detection and parsing for Guardian Review tool calls.
 */

import type { CanonicalToolKind } from "./canonical-tool"
import type { SessionToolCall } from "./types"

export type GuardianReviewStatus =
  | "approved"
  | "denied"
  | "aborted"
  | "timed_out"
  | "in_progress"
  | "unknown"

export type GuardianRiskLevel = "low" | "medium" | "high" | "critical" | (string & {})

export type GuardianReviewData = {
  readonly reviewStatus: GuardianReviewStatus
  readonly riskLevel?: GuardianRiskLevel
  readonly userAuthorization?: string
  readonly rationale?: string
  readonly action?: unknown
}

type GuardianToolInput = Pick<
  SessionToolCall,
  "toolCallId" | "args" | "result" | "content" | "status"
> & {
  readonly canonicalKind?: CanonicalToolKind
}

export function isGuardianReviewTool(
  toolCall: Pick<SessionToolCall, "toolCallId"> & { readonly canonicalKind?: CanonicalToolKind },
): boolean {
  return (
    toolCall.canonicalKind === "guardian_review" ||
    toolCall.toolCallId.startsWith("guardian_assessment:")
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function normalizeReviewStatus(raw: unknown): GuardianReviewStatus | undefined {
  if (typeof raw !== "string") return undefined
  const s = raw.trim().toLowerCase()
  if (s === "approved" || s === "allow" || s === "allowed") return "approved"
  if (s === "denied" || s === "deny" || s === "rejected") return "denied"
  if (s === "aborted" || s === "abort" || s === "cancelled" || s === "canceled") return "aborted"
  if (s === "timedout" || s === "timed_out" || s === "timed out") return "timed_out"
  if (
    s === "in_progress" ||
    s === "in-progress" ||
    s === "in progress" ||
    s === "pending" ||
    s === "reviewing"
  ) {
    return "in_progress"
  }
  return undefined
}

function normalizeRiskLevel(raw: unknown): GuardianRiskLevel | undefined {
  const s = nonEmptyString(raw)
  if (!s) return undefined
  const lower = s.toLowerCase()
  if (lower === "low" || lower === "medium" || lower === "high" || lower === "critical") {
    return lower
  }
  return s
}

function formatGuardianAction(raw: unknown): string | undefined {
  const str = nonEmptyString(raw)
  if (str !== undefined) return str
  if (!isRecord(raw) || typeof raw.type !== "string") return undefined
  const src = raw.source === "unifiedExec" ? "exec" : raw.source === "shell" ? "shell" : undefined
  if (raw.type === "command" && typeof raw.command === "string") {
    return src ? `${src} ${raw.command}` : raw.command
  }
  if (raw.type === "execve") {
    const argv = Array.isArray(raw.argv)
      ? raw.argv.filter((a): a is string => typeof a === "string")
      : []
    const cmd =
      argv.length > 0 ? argv.join(" ") : typeof raw.program === "string" ? raw.program : ""
    if (cmd) return src ? `${src} ${cmd}` : cmd
  }
  if (raw.type === "writeStdin" && typeof raw.processId === "string") {
    return `write stdin to process ${raw.processId}`
  }
  if (raw.type === "applyPatch" && Array.isArray(raw.files)) {
    return raw.files.length === 1 && typeof raw.files[0] === "string"
      ? `apply_patch touching ${raw.files[0]}`
      : `apply_patch touching ${raw.files.length} files`
  }
  if (raw.type === "networkAccess") {
    const label = nonEmptyString(raw.target) ?? nonEmptyString(raw.host)
    if (label) return `network access to ${label}`
  }
  if (raw.type === "mcpToolCall" && typeof raw.toolName === "string") {
    const label = nonEmptyString(raw.connectorName) ?? nonEmptyString(raw.server) ?? "mcp"
    return `MCP ${raw.toolName} on ${label}`
  }
  if (raw.type === "requestPermissions") {
    return nonEmptyString(raw.reason) ?? "request additional permissions"
  }
  return undefined
}

function extractFromRecord(rec: Record<string, unknown>): Partial<GuardianReviewData> {
  const rev = isRecord(rec.review) ? rec.review : rec
  const rawStatus =
    rev.reviewStatus ??
    rev.review_status ??
    rev.decision ??
    rev.status ??
    rec.reviewStatus ??
    rec.review_status ??
    rec.decision ??
    rec.status
  const reviewStatus = normalizeReviewStatus(rawStatus)
  const riskLevel = normalizeRiskLevel(
    rev.riskLevel ?? rev.risk_level ?? rev.risk ?? rec.riskLevel ?? rec.risk_level ?? rec.risk,
  )
  const userAuthorization = nonEmptyString(
    rev.userAuthorization ??
      rev.user_authorization ??
      rev.authorization ??
      rec.userAuthorization ??
      rec.user_authorization ??
      rec.authorization,
  )
  const rationale = nonEmptyString(
    rev.rationale ??
      rev.reason ??
      rev.explanation ??
      rec.rationale ??
      rec.reason ??
      rec.explanation,
  )
  const action = rec.action !== undefined ? rec.action : undefined

  return {
    ...(reviewStatus !== undefined ? { reviewStatus } : {}),
    ...(riskLevel !== undefined ? { riskLevel } : {}),
    ...(userAuthorization !== undefined ? { userAuthorization } : {}),
    ...(rationale !== undefined ? { rationale } : {}),
    ...(action !== undefined ? { action } : {}),
  }
}

function extractContentText(content: unknown[] | undefined): string | undefined {
  if (!Array.isArray(content) || content.length === 0) return undefined
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item)
      continue
    }
    if (!isRecord(item)) continue
    if (typeof item.text === "string") {
      parts.push(item.text)
      continue
    }
    if (isRecord(item.content) && typeof item.content.text === "string") {
      parts.push(item.content.text)
    }
  }
  const joined = parts.join("\n").trim()
  return joined.length > 0 ? joined : undefined
}

function parseContentText(text: string): Partial<GuardianReviewData> {
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) return extractFromRecord(parsed)
  } catch {
    // Not JSON — fall through to line-based parsing.
  }

  let reviewStatus: GuardianReviewStatus | undefined
  let riskLevel: GuardianRiskLevel | undefined
  let userAuthorization: string | undefined
  let rationale: string | undefined
  let action: string | undefined

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const colonIdx = line.indexOf(":")
    if (colonIdx > 0) {
      const key = line.slice(0, colonIdx).trim().toLowerCase()
      const val = line.slice(colonIdx + 1).trim()
      if (!val) continue
      if (key === "status" || key === "review status" || key === "decision") {
        reviewStatus ??= normalizeReviewStatus(val)
      } else if (key === "risk" || key === "risk level" || key === "risk_level") {
        riskLevel ??= normalizeRiskLevel(val)
      } else if (
        key === "user authorization" ||
        key === "user_authorization" ||
        key === "authorization"
      ) {
        userAuthorization ??= val
      } else if (key === "rationale" || key === "reason" || key === "explanation") {
        rationale ??= val
      } else if (key === "action") {
        action ??= val
      }
    }
  }

  if (reviewStatus === undefined) {
    const lower = text.toLowerCase()
    if (/\bapproved\b/.test(lower)) reviewStatus = "approved"
    else if (/\bdenied\b/.test(lower)) reviewStatus = "denied"
    else if (/\baborted\b/.test(lower)) reviewStatus = "aborted"
  }

  return {
    ...(reviewStatus !== undefined ? { reviewStatus } : {}),
    ...(riskLevel !== undefined ? { riskLevel } : {}),
    ...(userAuthorization !== undefined ? { userAuthorization } : {}),
    ...(rationale !== undefined ? { rationale } : {}),
    ...(action !== undefined ? { action } : {}),
  }
}

export function parseGuardianReview(toolCall: GuardianToolInput): GuardianReviewData | undefined {
  if (!isGuardianReviewTool(toolCall)) return undefined

  const fromResult = isRecord(toolCall.result) ? extractFromRecord(toolCall.result) : {}
  const fromArgs = isRecord(toolCall.args) ? extractFromRecord(toolCall.args) : {}
  const contentText = extractContentText(toolCall.content)
  const fromContent = contentText !== undefined ? parseContentText(contentText) : {}

  const reviewStatus: GuardianReviewStatus =
    fromResult.reviewStatus ??
    fromContent.reviewStatus ??
    fromArgs.reviewStatus ??
    (toolCall.status === "in_progress" || toolCall.status === "pending" ? "in_progress" : "unknown")

  const riskLevel = fromResult.riskLevel ?? fromContent.riskLevel ?? fromArgs.riskLevel
  const userAuthorization =
    fromResult.userAuthorization ?? fromContent.userAuthorization ?? fromArgs.userAuthorization
  const rationale = fromResult.rationale ?? fromContent.rationale ?? fromArgs.rationale
  const rawAction = fromArgs.action ?? fromResult.action
  const action = nonEmptyString(fromContent.action) ?? formatGuardianAction(rawAction) ?? rawAction

  return {
    reviewStatus,
    ...(riskLevel !== undefined ? { riskLevel } : {}),
    ...(userAuthorization !== undefined ? { userAuthorization } : {}),
    ...(rationale !== undefined ? { rationale } : {}),
    ...(action !== undefined ? { action } : {}),
  }
}

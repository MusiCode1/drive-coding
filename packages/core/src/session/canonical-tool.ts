/**
 * canonical-tool.ts — Canonical tool kinds and pure catalog matching.
 *
 * Pure core: no IO, no config loading. Catalog rules are compiled in
 * `@drive-coding/provider/config` and passed in via `ReduceOptions.toolCatalog`.
 */

export const CANONICAL_TOOL_KINDS = [
  "generic",
  "execute",
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "fetch",
  "think",
  "switch_mode",
  "subagent",
  "scope_expired",
  "mcp",
  "guardian_review",
  "web_search",
] as const

export type CanonicalToolKind = (typeof CANONICAL_TOOL_KINDS)[number]

const CANONICAL_KIND_SET: ReadonlySet<string> = new Set(CANONICAL_TOOL_KINDS)

export function isCanonicalToolKind(value: unknown): value is CanonicalToolKind {
  return typeof value === "string" && CANONICAL_KIND_SET.has(value)
}

export type ToolCatalogMatcher = {
  readonly name?: string
  readonly kind?: string
  readonly toolCallIdPrefix?: string
  readonly title?: string
  readonly titlePrefix?: string
}

export type ToolCatalogRule = {
  readonly match: ToolCatalogMatcher
  readonly canonicalKind: CanonicalToolKind
}

export type ToolCatalogRules = {
  readonly rules: readonly ToolCatalogRule[]
}

export type ToolKindInput = {
  readonly toolCallId: string
  readonly name?: string
  readonly kind?: string
  readonly title?: string
}

export function matchesToolRule(input: ToolKindInput, match: ToolCatalogMatcher): boolean {
  let hasCondition = false
  if (match.name !== undefined) {
    hasCondition = true
    if (input.name !== match.name) return false
  }
  if (match.kind !== undefined) {
    hasCondition = true
    if (input.kind !== match.kind) return false
  }
  if (match.toolCallIdPrefix !== undefined) {
    hasCondition = true
    if (!input.toolCallId.startsWith(match.toolCallIdPrefix)) return false
  }
  if (match.title !== undefined) {
    hasCondition = true
    if (input.title !== match.title) return false
  }
  if (match.titlePrefix !== undefined) {
    hasCondition = true
    if (typeof input.title !== "string" || !input.title.startsWith(match.titlePrefix)) return false
  }
  return hasCondition
}

export function isToolClassified(input: ToolKindInput, catalog: ToolCatalogRules): boolean {
  return catalog.rules.some((rule) => matchesToolRule(input, rule.match))
}

export function resolveCanonicalKind(
  input: ToolKindInput,
  catalog?: ToolCatalogRules,
): CanonicalToolKind {
  if (catalog) {
    for (const rule of catalog.rules) {
      if (matchesToolRule(input, rule.match)) return rule.canonicalKind
    }
  }
  if (isCanonicalToolKind(input.kind)) return input.kind
  return "generic"
}

export function unclassifiedTool(catalog: ToolCatalogRules, update: unknown): string | undefined {
  if (typeof update !== "object" || update === null || Array.isArray(update)) return undefined
  const u = update as Record<string, unknown>
  if (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") return undefined
  if (typeof u.toolCallId !== "string") return undefined

  const kind = typeof u.kind === "string" ? u.kind : undefined
  const title = typeof u.title === "string" ? u.title : undefined
  const name = kind ?? title ?? "tool"
  const input: ToolKindInput = {
    toolCallId: u.toolCallId,
    name,
    ...(kind !== undefined ? { kind } : {}),
    ...(title !== undefined ? { title } : {}),
  }
  if (isToolClassified(input, catalog)) return undefined
  return kind ?? title ?? u.toolCallId
}

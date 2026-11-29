import {
  isCanonicalToolKind,
  type ToolCatalogMatcher,
  type ToolCatalogRule,
  type ToolCatalogRules,
  unclassifiedTool,
} from "@drive-coding/core/session"
import { loadCliSpecsOverride } from "./cli-config-file.js"
import defaultsJson from "./tool-catalog.json" with { type: "json" }
import type { VerifiedAgainst } from "./tool-output-field-types.js"

export { unclassifiedTool }

export type ToolCatalogEntry = {
  readonly verifiedAgainst: VerifiedAgainst
  readonly rules: readonly ToolCatalogRule[]
}

const MATCHER_KEYS = ["name", "kind", "toolCallIdPrefix", "title", "titlePrefix"] as const

function validateVerifiedAgainst(raw: unknown, context: string): VerifiedAgainst {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`[tool-catalog] ${context}.verifiedAgainst must be an object`)
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.bridge !== "string" || obj.bridge.length === 0) {
    throw new Error(`[tool-catalog] ${context}.verifiedAgainst.bridge must be a non-empty string`)
  }
  if (typeof obj.version !== "string" || obj.version.length === 0) {
    throw new Error(`[tool-catalog] ${context}.verifiedAgainst.version must be a non-empty string`)
  }
  return { bridge: obj.bridge, version: obj.version }
}

function validateRule(raw: unknown, context: string): ToolCatalogRule {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`[tool-catalog] ${context} must be an object`)
  }
  const obj = raw as Record<string, unknown>
  if (!isCanonicalToolKind(obj.canonicalKind)) {
    throw new Error(`[tool-catalog] ${context}.canonicalKind is invalid`)
  }
  if (typeof obj.match !== "object" || obj.match === null || Array.isArray(obj.match)) {
    throw new Error(`[tool-catalog] ${context}.match must be an object`)
  }
  const matchObj = obj.match as Record<string, unknown>
  const matcher: Record<string, string> = {}
  for (const key of MATCHER_KEYS) {
    if (matchObj[key] === undefined) continue
    if (typeof matchObj[key] !== "string" || matchObj[key].length === 0) {
      throw new Error(`[tool-catalog] ${context}.match.${key} must be a non-empty string`)
    }
    matcher[key] = matchObj[key]
  }
  if (Object.keys(matcher).length === 0) {
    throw new Error(`[tool-catalog] ${context}.match must specify at least one condition`)
  }
  return {
    match: matcher as ToolCatalogMatcher,
    canonicalKind: obj.canonicalKind,
  }
}

function validateCatalogEntry(kind: string, raw: unknown): ToolCatalogEntry {
  const context = `[tool-catalog] defaults["${kind}"]`
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${context} must be an object`)
  }
  const obj = raw as Record<string, unknown>
  const verifiedAgainst = validateVerifiedAgainst(obj.verifiedAgainst, context)
  if (!Array.isArray(obj.rules) || obj.rules.length === 0) {
    throw new Error(`${context}.rules must be a non-empty array`)
  }
  const rules = obj.rules.map((r, i) => validateRule(r, `${context}.rules[${i}]`))
  return { verifiedAgainst, rules }
}

function loadValidatedDefaults(): Readonly<Record<string, ToolCatalogEntry>> {
  if (typeof defaultsJson !== "object" || defaultsJson === null || Array.isArray(defaultsJson)) {
    throw new Error("[tool-catalog] tool-catalog.json must be a JSON object")
  }
  return Object.fromEntries(
    Object.entries(defaultsJson).map(([kind, value]) => [kind, validateCatalogEntry(kind, value)]),
  )
}

const DEFAULT_CATALOGS = loadValidatedDefaults()

export function getToolCatalogRules(
  cliKind: string,
  env?: NodeJS.ProcessEnv,
): ToolCatalogRules | undefined {
  // Load overrides so env-driven CLI_SPECS_FILE errors/invalidations behave consistently.
  void loadCliSpecsOverride(env)
  const entry = Object.hasOwn(DEFAULT_CATALOGS, cliKind) ? DEFAULT_CATALOGS[cliKind] : undefined
  if (!entry) return undefined
  return { rules: entry.rules }
}

/** @internal — tests only */
export function getDefaultToolCatalogsForTest(): Readonly<Record<string, ToolCatalogEntry>> {
  return DEFAULT_CATALOGS
}

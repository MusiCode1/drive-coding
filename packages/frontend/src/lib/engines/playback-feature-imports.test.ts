import { readdirSync, readFileSync } from "node:fs"
import { resolve, sep } from "node:path"
import {
  createSourceFile,
  forEachChild,
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isImportDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isStringLiteralLike,
  type Node,
  ScriptTarget,
  SyntaxKind,
} from "typescript"
import { expect, test } from "vitest"

const frontend = resolve(import.meta.dirname, "../..")
const core = resolve(frontend, "../../core/src")
const feature = resolve(frontend, "lib/features/playback-segments")
const connectors = new Set([
  resolve(frontend, "lib/components/chat/ChatOverlay.svelte"),
  resolve(frontend, "lib/components/settings/VoiceSpeechSettingsCard.svelte"),
])

function featureReferences(file: string, text: string): string[] {
  const matches: string[] = []
  const source = createSourceFile(file.replace(/\.svelte$/, ".ts"), text, ScriptTarget.Latest)
  function record(specifier: Node | undefined) {
    if (!specifier || !isStringLiteralLike(specifier)) return
    const prefix = "$lib/"
    const target = specifier.text.startsWith(prefix)
      ? resolve(frontend, "lib", specifier.text.slice(prefix.length))
      : resolve(file, "..", specifier.text)
    if (target === feature || target.startsWith(feature + sep)) matches.push(specifier.text)
  }
  function visit(node: Node) {
    if (isImportDeclaration(node) || isExportDeclaration(node)) record(node.moduleSpecifier)
    if (isExternalModuleReference(node)) record(node.expression)
    if (isImportTypeNode(node) && isLiteralTypeNode(node.argument)) record(node.argument.literal)
    if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) {
      record(node.arguments[0])
    }
    forEachChild(node, visit)
  }
  visit(source)
  return matches
}

function violations(file: string, text: string): string[] {
  if (connectors.has(file) || file.startsWith(feature + sep)) return []
  if (!text.includes("playback-segments") && !/\\[ux]/.test(text)) return []
  const script = file.endsWith(".svelte")
    ? Array.from(text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g), (match) => match[1]).join(
        "\n",
      )
    : text
  return featureReferences(file, script)
}

test("only the chat and settings connectors depend on the playback segments feature", () => {
  const banned: string[] = []
  for (const root of [frontend, core]) {
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:[cm]?[jt]sx?|svelte)$/.test(entry.name)) continue
      const file = resolve(entry.parentPath, entry.name)
      for (const dependency of violations(file, readFileSync(file, "utf8"))) {
        banned.push(`${file}: ${dependency}`)
      }
    }
  }
  expect(banned).toEqual([])
})

test("negative control catches static, relative type and dynamic feature dependencies", () => {
  const file = resolve(frontend, "lib/engines/negative-control.ts")
  expect(
    violations(
      file,
      [
        'import Panel from "$lib/features/playback-segments/PlaybackSegmentsPanel.svelte"',
        'export type { Status } from "../features/playback-segments/status"',
        'void import("../features/playback-segments/index")',
      ].join("\n"),
    ),
  ).toEqual([
    "$lib/features/playback-segments/PlaybackSegmentsPanel.svelte",
    "../features/playback-segments/status",
    "../features/playback-segments/index",
  ])
})

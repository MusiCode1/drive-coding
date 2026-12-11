import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { expect, test } from "vitest"

const ROOT = fileURLToPath(new URL("../", import.meta.url))
const SCANNER = "tests/purity.test.ts"
const CACHE_KEY = "src/cache-key.ts"
const LIVE_SESSION = "src/live-session.ts"
const REQUEST_QUEUE = "src/tts-request-queue.ts"
const PLAYLIST_ADMISSION = "src/audio-playlist-admission.ts"
const PLAYLIST_TYPES = "src/audio-playlist-types.ts"
const REQUEST_POLICY = "src/playback-request-policy.ts"
const REQUEST_FAILURE = "src/tts-request-failure.ts"
const REQUEST_OBSERVATION = "src/playback-request-observation.ts"
const REQUEST_MODULES = [
  REQUEST_QUEUE,
  PLAYLIST_ADMISSION,
  PLAYLIST_TYPES,
  REQUEST_POLICY,
  REQUEST_FAILURE,
  REQUEST_OBSERVATION,
] as const
const REQUEST_PLATFORM_NAMES = new Set([
  "clearTimeout",
  "clearInterval",
  "Intl",
  "AbortController",
  "AbortSignal",
  "DOMException",
  "$state",
  "$derived",
  "$effect",
  "$props",
  "$bindable",
  "$inspect",
  "$host",
])
const SOURCE_TEST = "src/live-agent-prompt.test.ts"
const SOURCE_TEST_IMPORTS = new Set(["node:fs", "node:path", "node:url"])
const MODULE_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/
const TEST_EXTENSION = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/
const PLATFORM_NAMES = new Set([
  "window",
  "document",
  "navigator",
  "AudioContext",
  "MediaSource",
  "localStorage",
  "fetch",
  "WebSocket",
  "XMLHttpRequest",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "Date",
  "performance",
  "process",
  "Buffer",
  "console",
  "globalThis",
  "crypto",
])

type Diagnostic = {
  rule: string
  location: string
  detail: string
}

function isTest(file: string): boolean {
  return file.startsWith("tests/") || TEST_EXTENSION.test(file)
}

function scanModules(root: string) {
  const files = new Set<string>()
  const diagnostics: Diagnostic[] = []

  function scan(file: string) {
    const path = join(root, file)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) scan(`${file}/${name}`)
    } else if (!stat.isFile()) {
      diagnostics.push({
        rule: "scan-boundary",
        location: file,
        detail: "Expected a regular file or directory",
      })
    } else if (file !== SCANNER && MODULE_EXTENSION.test(file)) {
      files.add(file)
    }
  }

  scan("src")
  scan("tests")
  return { files, diagnostics }
}

function localCandidates(path: string): string[] {
  const sourceExtension = { ".js": ".ts", ".jsx": ".tsx", ".mjs": ".mts", ".cjs": ".cts" }
  for (const [emitted, source] of Object.entries(sourceExtension)) {
    if (path.endsWith(emitted)) return [path.slice(0, -emitted.length) + source, path]
  }
  if (MODULE_EXTENSION.test(path)) return [path]
  return [
    `${path}.ts`,
    `${path}.tsx`,
    `${path}.js`,
    `${path}.jsx`,
    `${path}/index.ts`,
    `${path}/index.js`,
  ]
}

function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent
  if (ts.isBindingElement(parent)) return parent.propertyName === node
  if (
    ts.isPropertyAccessExpression(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent)
  ) {
    return parent.name === node
  }
  return ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)
}

function isMathTypeOnly(node: ts.Identifier): boolean {
  let entity: ts.EntityName = node
  while (ts.isQualifiedName(entity.parent)) entity = entity.parent
  return ts.isPartOfTypeNode(entity) || ts.isTypeQueryNode(entity.parent)
}

function isRandomOrDynamicMember(name: ts.Node): boolean {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text === "random"
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) {
    return name.expression.text === "random"
  }
  return true
}

function isOpaqueOrRandomMathUse(node: ts.Identifier): boolean {
  let reference: ts.Node = node
  while (
    ts.isParenthesizedExpression(reference.parent) ||
    ts.isAsExpression(reference.parent) ||
    ts.isTypeAssertionExpression(reference.parent) ||
    ts.isNonNullExpression(reference.parent) ||
    ts.isSatisfiesExpression(reference.parent)
  ) {
    reference = reference.parent
  }
  const parent = reference.parent

  if (ts.isPropertyAccessExpression(parent) && parent.expression === reference) {
    return parent.name.text === "random"
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === reference) {
    return (
      !ts.isStringLiteralLike(parent.argumentExpression) ||
      parent.argumentExpression.text === "random"
    )
  }
  if (
    (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
    parent.initializer === reference &&
    ts.isObjectBindingPattern(parent.name)
  ) {
    return parent.name.elements.some((element) => {
      const property = element.propertyName ?? element.name
      return element.dotDotDotToken !== undefined || isRandomOrDynamicMember(property)
    })
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === reference &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isObjectLiteralExpression(parent.left)
  ) {
    return parent.left.properties.some((property) => {
      return !property.name || isRandomOrDynamicMember(property.name)
    })
  }

  // A whole Math object can carry random into another binding or function.
  return true
}

function isDigestCall(node: ts.Identifier): boolean {
  const subtle = node.parent
  if (
    !ts.isPropertyAccessExpression(subtle) ||
    subtle.expression !== node ||
    subtle.name.text !== "subtle"
  ) {
    return false
  }
  const digest = subtle.parent
  return (
    ts.isPropertyAccessExpression(digest) &&
    digest.expression === subtle &&
    digest.name.text === "digest" &&
    ts.isCallExpression(digest.parent) &&
    digest.parent.expression === digest
  )
}

function isDeferredExecutor(executor: ts.Expression | undefined, callbackCount: number): boolean {
  if (
    !executor ||
    !ts.isArrowFunction(executor) ||
    executor.modifiers?.length ||
    !ts.isBlock(executor.body) ||
    executor.parameters.length !== callbackCount ||
    executor.body.statements.length !== callbackCount
  ) {
    return false
  }
  return executor.body.statements.every((statement, index) => {
    const parameter = executor.parameters[index]
    if (!parameter || !ts.isIdentifier(parameter.name) || !ts.isExpressionStatement(statement)) {
      return false
    }
    const assignment = statement.expression
    return (
      ts.isBinaryExpression(assignment) &&
      assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(assignment.left) &&
      ts.isIdentifier(assignment.right) &&
      assignment.right.text === parameter.name.text
    )
  })
}

function isRequestPromiseUse(node: ts.Identifier, file: string): boolean {
  if (file !== REQUEST_QUEUE && file !== PLAYLIST_ADMISSION) return false
  const parent = node.parent
  if (ts.isNewExpression(parent) && parent.expression === node) {
    return (
      parent.arguments?.length === 1 &&
      isDeferredExecutor(parent.arguments[0], file === REQUEST_QUEUE ? 2 : 1)
    )
  }
  return (
    file === REQUEST_QUEUE &&
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node &&
    parent.questionDotToken === undefined &&
    parent.name.text === "reject" &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent &&
    parent.parent.questionDotToken === undefined &&
    parent.parent.arguments.length === 1
  )
}

function isDecisionImport(file: string, candidate: string, specifier: ts.Node): boolean {
  if (file === REQUEST_FAILURE) return false
  if (candidate === "src/tts-queue.ts") return true
  const declaration = specifier.parent
  return (
    file === REQUEST_POLICY &&
    (candidate === PLAYLIST_TYPES || candidate === REQUEST_FAILURE) &&
    ts.isImportDeclaration(declaration) &&
    declaration.importClause?.isTypeOnly === true
  )
}

function checkModule(root: string, file: string, text: string, files: ReadonlySet<string>) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const diagnostics: Diagnostic[] = []
  const testFile = isTest(file)
  const cacheKey = file === CACHE_KEY
  const requestModule = REQUEST_MODULES.some((path) => path === file)
  const decisionModule =
    file === REQUEST_POLICY || file === REQUEST_FAILURE || file === PLAYLIST_TYPES

  function report(rule: string, node: ts.Node, detail: string) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
    diagnostics.push({ rule, location: `${file}:${line + 1}:${character + 1}`, detail })
  }

  function checkImport(node: ts.Node) {
    if (!ts.isStringLiteralLike(node)) {
      report("literal-import", node, "Expected a literal module specifier")
      return
    }

    const spec = node.text
    if (spec === "arktype" || (testFile && spec === "vitest")) {
      if (decisionModule) report("decision-import", node, spec)
      return
    }
    if (file === SOURCE_TEST && SOURCE_TEST_IMPORTS.has(spec)) return
    if (!/^\.\.?($|\/)/.test(spec)) {
      report("external-import", node, spec)
      return
    }

    const target = relative(root, resolve(root, dirname(file), spec))
      .split(sep)
      .join("/")
    if (target === ".." || target.startsWith("../") || isAbsolute(target)) {
      report("outside-package", node, spec)
      return
    }

    const candidate = localCandidates(target).find((path) => files.has(path))
    if (candidate === undefined) {
      report("unscanned-import", node, spec)
    } else if (!testFile && isTest(candidate)) {
      report("production-imports-test", node, spec)
    } else if (decisionModule && !isDecisionImport(file, candidate, node)) {
      report("decision-import", node, spec)
    }
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) checkImport(node.moduleSpecifier)
    } else if (ts.isExternalModuleReference(node)) {
      report("commonjs", node, "import = require")
    } else if (ts.isImportTypeNode(node)) {
      checkImport(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      checkImport(node.arguments[0] ?? node)
    }

    if (ts.isIdentifier(node) && !isPropertyName(node)) {
      const name = node.text
      if (name === "require") {
        report("commonjs", node, name)
      } else if (!testFile && PLATFORM_NAMES.has(name)) {
        if (!(cacheKey && name === "crypto" && isDigestCall(node))) {
          report("platform", node, name)
        }
      } else if (
        requestModule &&
        REQUEST_PLATFORM_NAMES.has(name) &&
        !(
          (name === "AbortController" || name === "AbortSignal") &&
          ts.isTypeReferenceNode(node.parent)
        )
      ) {
        report("platform", node, name)
      } else if (
        !testFile &&
        name === "Math" &&
        !isMathTypeOnly(node) &&
        isOpaqueOrRandomMathUse(node)
      ) {
        report("platform", node, "Math.random or access to Math without a fixed member name")
      } else if (
        !testFile &&
        name === "Promise" &&
        !ts.isPartOfTypeNode(node) &&
        !isRequestPromiseUse(node, file)
      ) {
        report("synchronous-core", node, name)
      }
    }

    if (
      !testFile &&
      !cacheKey &&
      file !== LIVE_SESSION &&
      file !== REQUEST_QUEUE &&
      (ts.isAwaitExpression(node) ||
        node.kind === ts.SyntaxKind.AsyncKeyword ||
        node.kind === ts.SyntaxKind.AwaitKeyword)
    ) {
      report("synchronous-core", node, ts.isAwaitExpression(node) ? "await" : node.getText(source))
    }

    ts.forEachChild(node, visit)
  }

  visit(source)
  return diagnostics
}

test("all voice-kit modules respect their dependency and runtime boundaries", () => {
  const { files, diagnostics } = scanModules(ROOT)
  expect(files).toContain("src/tts-queue.ts")
  expect(files).toContain("src/bt-remote.ts")
  expect(files).toContain("src/bt-chat-actions.ts")
  expect(files).toContain(LIVE_SESSION)
  expect(files).toContain(SOURCE_TEST)
  expect(files).toContain("tests/voice/cache-key.test.ts")
  for (const file of REQUEST_MODULES) expect(files).toContain(file)
  expect(files).toContain("tests/voice/tts-request-queue.test.ts")
  expect(files).toContain("tests/voice/playback-request-observation.test.ts")

  for (const file of files) {
    diagnostics.push(...checkModule(ROOT, file, readFileSync(join(ROOT, file), "utf8"), files))
  }

  expect(diagnostics).toEqual([])
})

test("discovery rejects symlinks before following them", () => {
  const root = mkdtempSync(join(tmpdir(), "voice-kit-purity-"))
  try {
    // A symlinked scan root must fail before discovery reads any modules through it.
    symlinkSync(ROOT, join(root, "src"), "dir")
    mkdirSync(join(root, "tests"))
    symlinkSync(join(ROOT, "src", "cache-key.ts"), join(root, "tests", "linked.ts"), "file")
    const { files, diagnostics } = scanModules(root)
    expect([...files]).toEqual([])
    expect(diagnostics.map(({ rule, location }) => [rule, location])).toEqual([
      ["scan-boundary", "src"],
      ["scan-boundary", "tests/linked.ts"],
    ])
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})

const LOCAL_FILES = new Set(["src/local.ts", "src/local.test.ts", "src/index.ts"])

test.each([
  ["external-import", 'import { voice } from "@drive-coding/core/voice"'],
  ["external-import", 'import type { Voice } from "@drive-coding/core/voice"'],
  ["external-import", 'import { tick } from "svelte"'],
  ["external-import", 'import { state } from "$lib/state"'],
  ["external-import", 'import { Tensor } from "onnxruntime-web"'],
  ["external-import", 'export { Voice } from "@drive-coding/core/voice"'],
  ["external-import", 'export type * from "@drive-coding/core/voice"'],
  ["external-import", 'import "svelte"'],
  ["external-import", 'type Voice = import("@drive-coding/core/voice").Voice'],
  ["external-import", 'void import("onnxruntime-node")'],
  ["literal-import", "void import(moduleName)"],
  ["commonjs", 'const voice = require("./local")'],
  ["commonjs", 'import voice = require("./local")'],
  ["outside-package", 'import "../../voice-kit-sibling/src/local.js"'],
  ["unscanned-import", 'import "./missing.js"'],
  ["production-imports-test", 'import type { Voice } from "./local.test.js"'],
  ["external-import", 'import { test } from "vitest"'],
  ["external-import", 'import { readFileSync } from "node:fs"', "src/local.test.ts"],
  ["external-import", 'import { spawn } from "node:child_process"', SOURCE_TEST],
  ["platform", "void window.location"],
  ["platform", "void document.body"],
  ["platform", "void navigator.language"],
  ["platform", "new AudioContext()"],
  ["platform", "new MediaSource()"],
  ["platform", 'localStorage.getItem("voice")'],
  ["platform", 'void fetch("/voice")'],
  ["platform", 'new WebSocket("/voice")'],
  ["platform", "new XMLHttpRequest()"],
  ["platform", "setTimeout(callback, 1)"],
  ["platform", "setInterval(callback, 1)"],
  ["platform", "setImmediate(callback)"],
  ["platform", "Date.now()"],
  ["platform", "performance.now()"],
  ["platform", "void process.env"],
  ["platform", 'Buffer.from("voice")'],
  ["platform", 'console.log("voice")'],
  ["platform", 'globalThis["fetch"]("/voice")'],
  ["platform", "Math.random()"],
  ["platform", 'Math["random"]()'],
  ["platform", '(Math)["random"]()'],
  ["platform", "const { random } = Math; export const value = random()"],
  ["platform", "const { random: next } = Math; export const value = next()"],
  ["platform", "({ random: next } = Math)"],
  ["platform", "({ [member]: next } = Math)"],
  ["platform", 'const { ["random"]: next } = Math'],
  ["platform", "const { floor, ...methods } = Math"],
  ["platform", "const otherMath = Math; otherMath.random()"],
  ["platform", "Math[method]()"],
  ["platform", 'crypto.subtle.digest("SHA-256", buf)'],
  ["platform", "crypto.getRandomValues(buf)", CACHE_KEY],
  ["platform", "const digest = crypto.subtle.digest", CACHE_KEY],
  ["platform", 'void fetch("/voice")', CACHE_KEY],
  ["platform", 'void fetch("/voice")', LIVE_SESSION],
  ["platform", "void window.location", LIVE_SESSION],
  ["synchronous-core", "Promise.resolve(voice)", LIVE_SESSION],
  ["synchronous-core", "const voice = await getVoice()", "src/bt-remote.ts"],
  ["synchronous-core", "const getVoice = async () => voice"],
  ["synchronous-core", "const voice = await getVoice()"],
  ["synchronous-core", "for await (const item of stream) consume(item)"],
  ["synchronous-core", "Promise.resolve(voice)"],
  ["synchronous-core", "Promise.resolve(voice)", "src/live-types.ts"],
] as const)("rejects %s in %s", (rule, text, file: string = "src/index.ts") => {
  const diagnostics = checkModule(ROOT, file, text, LOCAL_FILES)
  expect(diagnostics).toEqual([
    expect.objectContaining({ rule, location: expect.stringMatching(/^.+:1:[1-9]\d*$/) }),
  ])
})

test.each([
  [
    "src/index.ts",
    `import type { Voice } from "./local.js"
     import { type } from "arktype"
     export { local } from "./local"
     type Local = import("./local.js").Voice
     const { floor, min: smaller } = Math
     const rounded = floor(smaller(1.5, 2)) + Math["ceil"](2.5)
     const prompt = "Use fetch, Date, or Math.random"
     // The document and window globals are forbidden in source.
     const value = { document: prompt, fetch() { return this.document } }
     declare const ports: { fetch: () => string }
     ports.fetch()`,
  ],
  [
    "src/index.ts",
    `export type MathType = Math
     let floor: typeof Math.floor
     let smaller: typeof Math.min
     ;({ floor, min: smaller } = Math)
     export const rounded = floor(smaller(1.5, 2))`,
  ],
  ["src/local.test.ts", 'import { test } from "vitest"; void import("./local.js")'],
  [SOURCE_TEST, 'import "node:fs"; import "node:path"; import "node:url"'],
  ["src/live-types.ts", "interface LivePort { connect(): Promise<LiveSession> }"],
  ["src/tts-types.ts", "interface TtsPort { synthesize(): Promise<ReadableStream<Uint8Array>> }"],
  [
    CACHE_KEY,
    `export async function key(text: string): Promise<ArrayBuffer> {
       return await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
     }`,
  ],
  [
    LIVE_SESSION,
    `interface LivePort { connect(): Promise<void> }
     export async function open(port: LivePort): Promise<void> {
       await port.connect()
     }`,
  ],
])("accepts allowed syntax in %s", (file, text) => {
  expect(checkModule(ROOT, file, text, LOCAL_FILES)).toEqual([])
})

const REQUEST_FILES = new Set([...REQUEST_MODULES, "src/tts-queue.ts"])

test.each([REQUEST_QUEUE, PLAYLIST_ADMISSION])(
  "TTS orchestration stays platform-free in %s",
  (file) => {
    const cases = [
      ["platform", 'fetch("/voice")'],
      ["platform", "globalThis.fetch"],
      ["platform", "window.location"],
      ["platform", "Date.now()"],
      ["platform", "setTimeout(callback, 1)"],
      ["platform", "clearTimeout(timer)"],
      ["platform", "new Intl.DateTimeFormat()"],
      ["platform", "new AbortController()"],
      ["platform", "AbortSignal.timeout(1)"],
      ["platform", 'new DOMException("cancelled", "AbortError")'],
      ["platform", "$state()"],
      ["external-import", 'import type { Voice } from "@drive-coding/core/voice"'],
      ["external-import", 'import { readFileSync } from "node:fs"'],
      ["synchronous-core", "const deferred = DEFERRED; const Alias = Promise"],
      ["synchronous-core", "Promise.withResolvers()"],
      ["synchronous-core", "const reject = Promise.reject"],
      ["synchronous-core", "new Promise(executor)"],
    ] as const
    const deferred =
      file === REQUEST_QUEUE
        ? "new Promise((resolve, reject) => { finish = resolve; fail = reject })"
        : "new Promise((resolve) => { finish = resolve })"
    for (const [rule, snippet] of cases) {
      const source = snippet.replace("DEFERRED", deferred)
      expect(checkModule(ROOT, file, source, REQUEST_FILES), source).toEqual([
        expect.objectContaining({ rule }),
      ])
    }
  },
)

test.each([
  ["synchronous-core", "const decide = async () => true"],
  ["synchronous-core", "await run()"],
  ["synchronous-core", "Promise.reject(error)"],
  ["decision-import", 'import { TtsRequestQueue } from "./tts-request-queue"'],
  ["decision-import", 'export { PlaylistReplay } from "./audio-playlist-admission"'],
  ["decision-import", 'void import("./audio-playlist-admission")'],
] as const)("TTS policy rejects %s", (rule, source) => {
  expect(checkModule(ROOT, REQUEST_POLICY, source, REQUEST_FILES)).toEqual([
    expect.objectContaining({ rule }),
  ])
})

test("admission can defer completion but cannot await or reject", () => {
  expect(
    checkModule(ROOT, PLAYLIST_ADMISSION, "await run(); Promise.reject(error)", REQUEST_FILES),
  ).toEqual([
    expect.objectContaining({ rule: "synchronous-core", detail: "await" }),
    expect.objectContaining({ rule: "synchronous-core", detail: "Promise" }),
  ])
})

test("TTS orchestration can await or defer using injected ports", () => {
  expect(
    checkModule(
      ROOT,
      REQUEST_QUEUE,
      `
      async function start(attempt: AbortController) { await run(attempt) }
      const attempt = ports.createController()
      const done = new Promise<void>((complete, fail) => { resolve = complete; reject = fail })
      const cancel = ports.schedule(() => attempt.abort(reason), 100)
      cancel()
      if (attempt.signal.aborted) Promise.reject(attempt.signal.reason)
    `,
      REQUEST_FILES,
    ),
  ).toEqual([])
  expect(
    checkModule(
      ROOT,
      PLAYLIST_ADMISSION,
      `
      const ready = new Promise<boolean>((complete) => { resolve = complete })
      const cancel = schedule(() => resolve(false), 100)
      cancel()
    `,
      REQUEST_FILES,
    ),
  ).toEqual([])
  expect(
    checkModule(
      ROOT,
      REQUEST_POLICY,
      `
      import type { PlaylistItem } from "./audio-playlist-types"
      import type { TtsRequestFailure } from "./tts-request-failure"
      import { compareOrderKey } from "./tts-queue"
    `,
      REQUEST_FILES,
    ),
  ).toEqual([])
})

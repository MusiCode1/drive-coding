import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { scanBoundaryViolations } from "./import-boundary-scan.js"

const packageSource = fileURLToPath(new URL("./", import.meta.url))

it("keeps project-files free of backend, agent-runtime, provider, frontend, acp-wire", () => {
  expect(scanBoundaryViolations(packageSource)).toEqual([])
})

it("detects forbidden workspace imports (negative control)", () => {
  const temp = mkdtempSync(join(tmpdir(), "pf-boundary-"))
  const root = join(temp, "packages", "project-files", "src")
  try {
    const files = {
      "bad-backend.ts": 'import "@drive-coding/backend"',
      "bad-fe.ts": 'export type X = import("@drive-coding/frontend").X',
      "bad-runtime.ts": 'import "@drive-coding/agent-runtime/host"',
    }
    for (const [file, source] of Object.entries(files)) {
      const path = join(root, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, source)
    }
    expect(scanBoundaryViolations(root).length).toBeGreaterThan(0)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
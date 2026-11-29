import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { scanBoundaryViolations } from "./import-boundary-scan.js"

const packageSource = fileURLToPath(new URL("../src/", import.meta.url))

it("keeps all runtime sources independent of BE and confines provider imports to host", () => {
  expect(scanBoundaryViolations(packageSource)).toEqual([])
})

it("detects backend imports from host and provider imports outside host", () => {
  const temp = mkdtempSync(join(tmpdir(), "runtime-boundary-"))
  const root = join(temp, "packages", "agent-runtime", "src")
  try {
    const files = {
      "client/late.ts": 'void import("@drive-coding/provider/spawn")',
      "host/access.ts": 'export { getStateDir } from "../../../backend/src/paths.js"',
      "host/local.ts": 'import "@drive-coding/provider"',
      "shared.ts": 'type Client = import("@drive-coding/provider/client").AcpClient',
      "sockets/alias.ts": 'import "@drive-coding/backend"',
    }
    for (const [file, source] of Object.entries(files)) {
      const path = join(root, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, source)
    }
    expect(scanBoundaryViolations(root)).toEqual([
      "client/late.ts: @drive-coding/provider/spawn",
      "host/access.ts: ../../../backend/src/paths.js",
      "shared.ts: @drive-coding/provider/client",
      "sockets/alias.ts: @drive-coding/backend",
    ])
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

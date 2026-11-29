import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  boundaryForbiddenPattern,
  boundaryRelPaths,
  scanBoundaryViolations,
} from "./import-boundary-scan.js"

const pkgSrcRoot = fileURLToPath(new URL("../src/", import.meta.url))

describe("agent-runtime import boundaries", () => {
  it("client, sockets, and shared sidecar-agent-env never import provider or backend", () => {
    expect(scanBoundaryViolations(pkgSrcRoot)).toEqual([])
    expect(boundaryRelPaths(pkgSrcRoot)).toContain("sidecar-agent-env.ts")
  })

  it("host may import provider — gate is not tautological", () => {
    const hostSidecar = readFileSync(join(pkgSrcRoot, "host/sidecar-backend.ts"), "utf8")
    expect(hostSidecar).toMatch(/@drive-coding\/provider/)
  })

  it("negative control: scanner catches a broken snippet", () => {
    expect(
      scanBoundaryViolations(pkgSrcRoot, ['import x from "@drive-coding/provider/spawn"']),
    ).toEqual(['<snippet:import x from "@drive-coding/provider/sp>'])
  })

  it("negative control: pattern matches relative backend paths", () => {
    expect(boundaryForbiddenPattern.test("packages/backend/src/paths.js")).toBe(true)
    expect(boundaryForbiddenPattern.test("from '../../../backend/src/paths.js'")).toBe(true)
  })
})

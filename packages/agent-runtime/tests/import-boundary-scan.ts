import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** Layers that must stay free of provider and backend imports (including shared root files). */
export const BOUNDARY_LAYERS = ["client", "sockets"] as const
export const BOUNDARY_ROOT_FILES = ["sidecar-agent-env.ts"] as const

const forbidden =
  /@drive-coding\/provider|packages\/backend|@drive-coding\/backend|\.\.\/.*\/backend\/|\.\.\/\.\.\/backend\//

function walkLayer(pkgSrcRoot: string, layer: string): string[] {
  const dir = join(pkgSrcRoot, layer)
  const out: string[] = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${layer}/${ent.name}`
    if (ent.isDirectory()) {
      out.push(...walkLayer(pkgSrcRoot, rel))
    } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".test.ts")) {
      out.push(rel)
    }
  }
  return out
}

export function boundaryRelPaths(pkgSrcRoot: string): string[] {
  return [
    ...BOUNDARY_LAYERS.flatMap((layer) => walkLayer(pkgSrcRoot, layer)),
    ...BOUNDARY_ROOT_FILES,
  ]
}

export function scanBoundaryViolations(pkgSrcRoot: string, extraSnippets: string[] = []): string[] {
  const offenders: string[] = []
  for (const rel of boundaryRelPaths(pkgSrcRoot)) {
    const text = readFileSync(join(pkgSrcRoot, rel), "utf8")
    if (forbidden.test(text)) offenders.push(rel)
  }
  for (const snippet of extraSnippets) {
    if (forbidden.test(snippet)) offenders.push(`<snippet:${snippet.slice(0, 40)}>`)
  }
  return offenders
}

export { forbidden as boundaryForbiddenPattern }

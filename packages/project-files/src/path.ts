import { relative, resolve } from "node:path"
import { realpath } from "node:fs/promises"

export function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\")
}

export function normalizeRealpath(real: string): string {
  return /^[a-zA-Z]:$/.test(real) ? `${real}\\` : real
}

export function isPathUnderRoot(root: string, candidate: string): boolean {
  const safeRoot = resolve(root)
  const target = resolve(candidate)
  if (target === safeRoot) return true
  const rel = relative(safeRoot, target)
  return rel !== "" && !rel.startsWith("..") && !isAbsolutePath(rel)
}

/** Lexical roots plus resolved targets (symlink roots included). */
export type ResolvedProjectRoots = {
  lexical: readonly string[]
  real: readonly string[]
}

export async function resolveProjectRoots(roots: readonly string[]): Promise<ResolvedProjectRoots> {
  const lexical = roots.map((r) => resolve(r))
  const real: string[] = []
  for (const root of lexical) {
    try {
      real.push(normalizeRealpath(await realpath(root)))
    } catch {
      real.push(root)
    }
  }
  return { lexical, real }
}

/** Path allowed when lexical request is under a configured root, or real path under resolved root. */
export function isUnderResolvedRoots(
  resolved: ResolvedProjectRoots,
  normalizedLexical: string,
  candidateReal: string,
): boolean {
  if (resolved.lexical.some((root) => isPathUnderRoot(root, normalizedLexical))) {
    return true
  }
  return isRealUnderResolvedRoots(resolved, candidateReal)
}

/** Symlink/target checks: resolved real path must stay inside a root (lexical or real). */
export function isRealUnderResolvedRoots(
  resolved: ResolvedProjectRoots,
  candidateReal: string,
): boolean {
  if (resolved.real.some((root) => isPathUnderRoot(root, candidateReal))) {
    return true
  }
  return resolved.lexical.some((root) => isPathUnderRoot(root, candidateReal))
}
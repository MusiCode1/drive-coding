import { relative, resolve } from "node:path"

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
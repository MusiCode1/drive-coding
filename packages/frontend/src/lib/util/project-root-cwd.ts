/**
 * project-root-cwd.ts — בחירת cwd ברירת מחדל ובדיקת גבולות שורש פרויקט (מצב מפוצל).
 */

import type { ServerOptions } from "$lib/adapters/options"

export type CwdPickResult = {
  cwd: string
  /** lastCwd היה מחוץ לשורשים המותרים */
  rejectedLastCwd?: boolean
}

export function normalizePathKey(path: string): string {
  const n = path.replace(/\\/g, "/").replace(/\/+$/, "")
  return n === "" ? "/" : n
}

/** האם `path` שווה לשורש או תחתיו (השוואה לקסיקלית אחרי נרמול מפרידים). */
export function isPathUnderProjectRoot(path: string, root: string): boolean {
  const p = normalizePathKey(path)
  const r = normalizePathKey(root)
  if (p === r) return true
  return p.startsWith(`${r}/`)
}

export function isPathAllowedByRoots(path: string, roots: string[]): boolean {
  if (roots.length === 0) return true
  return roots.some((root) => isPathUnderProjectRoot(path, root))
}

/** השורש הצר ביותר שמכיל את path (אם יש כמה). */
export function containingProjectRoot(path: string, roots: string[]): string | null {
  const matches = roots.filter((r) => isPathUnderProjectRoot(path, r))
  if (matches.length === 0) return null
  return matches.sort((a, b) => normalizePathKey(b).length - normalizePathKey(a).length)[0] ?? null
}

/**
 * ברירת מחדל ל-cwd במסך החיבור ובבורר.
 * מצב רגיל (אין projectRoots): lastCwd → homeDir.
 * מצב מפוצל: ערך שמור תקין → אותו; אחרת → שורש ראשון + rejectedLastCwd.
 */
export function pickDefaultCwd(opts: ServerOptions, lastCwd: string): CwdPickResult {
  const roots = opts.projectRoots
  if (!roots || roots.length === 0) {
    if (lastCwd.trim() !== "") return { cwd: lastCwd }
    return { cwd: opts.homeDir }
  }
  if (lastCwd.trim() !== "" && isPathAllowedByRoots(lastCwd, roots)) {
    return { cwd: lastCwd }
  }
  if (lastCwd.trim() !== "") {
    return { cwd: roots[0] ?? opts.homeDir, rejectedLastCwd: true }
  }
  return { cwd: roots[0] ?? opts.homeDir }
}

/** נקודת פתיחה לבורר — startPath תקין, אחרת pickDefaultCwd / שורש מכיל. */
export function folderPickerStartPath(
  opts: ServerOptions,
  lastCwd: string,
  startPath: string,
): string {
  const trimmed = startPath.trim()
  const roots = opts.projectRoots ?? []
  if (roots.length === 0) {
    if (trimmed !== "") return trimmed
    return pickDefaultCwd(opts, lastCwd).cwd
  }
  if (trimmed !== "" && isPathAllowedByRoots(trimmed, roots)) return trimmed
  const fromLast = lastCwd.trim()
  if (fromLast !== "" && isPathAllowedByRoots(fromLast, roots)) return fromLast
  return pickDefaultCwd(opts, lastCwd).cwd
}

/** גבול עליון לניווט אב ובreadcrumbs במצב מפוצל. */
export function pickerNavigationRoot(currentPath: string, roots: string[]): string | null {
  if (roots.length === 0) return null
  return containingProjectRoot(currentPath, roots) ?? roots[0] ?? null
}

export function isAtPickerNavigationRoot(currentPath: string, boundRoot: string | null): boolean {
  if (boundRoot === null) return false
  return normalizePathKey(currentPath) === normalizePathKey(boundRoot)
}
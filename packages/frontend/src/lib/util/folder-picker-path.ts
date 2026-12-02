/**
 * folder-picker-path.ts — ניווט נתיבים בבורר (cross-platform), ללא מצב UI.
 */

export function getPathSeparator(path: string): string {
  return path.includes("\\") ? "\\" : "/"
}

export function pathBreadcrumbs(path: string): string[] {
  return path.split(/[\\/]/).filter(Boolean)
}

export function isFilesystemRoot(path: string): boolean {
  return path === "/" || /^[a-zA-Z]:[\\/]?$/.test(path)
}

export function buildPathToBreadcrumbDepth(currentPath: string, index: number): string {
  const crumbs = pathBreadcrumbs(currentPath).slice(0, index + 1)
  const sep = getPathSeparator(currentPath)
  if (crumbs.length > 0 && /^[a-zA-Z]:$/.test(crumbs[0] ?? "")) {
    return `${crumbs[0]}${sep}${crumbs.slice(1).join(sep)}`
  }
  return `/${crumbs.join("/")}`
}

export function parentDirectoryPath(currentPath: string): string {
  const sep = getPathSeparator(currentPath)
  const trimmed = currentPath.replace(/[\\/]+$/, "")
  const lastSep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  if (lastSep <= 0) return "/"
  const parent = trimmed.slice(0, lastSep)
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}${sep}`
  return parent
}

export function appendPathSegment(currentPath: string, name: string): string {
  const sep = getPathSeparator(currentPath)
  const base = currentPath.replace(/[\\/]+$/, "")
  return `${base}${sep}${name}`
}
/**
 * file-uri-codec.ts — קידוד דו-כיווני path ⇄ file:// URI (סגמנט אחד בכל כיוון).
 *
 * HTTP: ה-query שומר `encodeURIComponent(uri)` פעם אחת על ה-URI הקנוני;
 * ה-BE מפענח את ה-query ואז מפענח את סגמנטי הנתיב פעם אחת.
 */

import { beUrl } from "./be-url"
import { basename } from "./path"

function splitPathSegments(absPath: string): string[] {
  const normalized = absPath.replace(/\\/g, "/")
  return normalized.split("/")
}

function encodeSegment(segment: string): string {
  if (segment === "" || /^[a-zA-Z]:$/.test(segment)) return segment
  return encodeURIComponent(segment)
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new URIError("malformed segment")
  }
}

/** נתיב אבסולוטי → URI קנוני `file://…` (כל סגמנט מקודד פעם אחת). */
export function absolutePathToFileUri(absPath: string): string {
  const segments = splitPathSegments(absPath)
  const encoded = segments.map(encodeSegment)
  const joined = encoded.join("/")
  const pathPart = joined.startsWith("/") ? joined : `/${joined}`
  return `file://${pathPart}`
}

/** `file://…` תקני → נתיב אבסולוטי מפוענח, או null אם לא file URI. */
export function fileUriToAbsolutePath(uri: string): string | null {
  if (!/^file:\/\//i.test(uri)) return null
  const rest = uri.slice("file://".length)
  if (rest === "") return null
  try {
    const segments = rest.split("/").map(decodeSegment)
    const joined = segments.join("/")
    return joined.startsWith("/") || /^[a-zA-Z]:/.test(joined) ? joined : `/${joined}`
  } catch {
    return null
  }
}

/** שם קובץ לתצוגה מתוך URI קנוני. */
export function fileNameFromFileUri(uri: string): string {
  const path = fileUriToAbsolutePath(uri) ?? uri.replace(/^file:\/\//i, "")
  return basename(path)
}

/** נרמול ל-URI קנוני; מחזיר null אם פענוח נכשל. */
export function canonicalFileUri(uri: string): string | null {
  if (/^file:\/\//i.test(uri)) {
    const path = fileUriToAbsolutePath(uri)
    if (path === null) return null
    return absolutePathToFileUri(path)
  }
  if (uri.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(uri)) {
    return absolutePathToFileUri(uri)
  }
  return null
}

/** URL לפרוקסי GET /api/fs/file — קידוד query פעם אחת על ה-URI הקנוני. */
export function fsFileProxyUrl(uri: string): string {
  return beUrl(`/api/fs/file?uri=${encodeURIComponent(uri)}`)
}

/** תיקיית הקובץ לפתרון תמונות יחסיות ב-Markdown. */
export function imageCwdFromFileUri(uri: string): string {
  const path = fileUriToAbsolutePath(uri) ?? uri.replace(/^file:\/\//i, "")
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  const dir = slash >= 0 ? path.slice(0, slash) : ""
  return dir === "" ? "/" : dir
}
/** טעינת תוכן קובץ מקומי דרך GET /api/fs/file — לשימוש ב-FileContentViewer. */

import { isRenderableText } from "$lib/util/content-type"
import { fsFileProxyUrl } from "$lib/util/file-uri-codec"

export type FileViewerLoad =
  | { kind: "text"; contentType: string; text: string }
  | { kind: "blob"; contentType: string; blob: Blob }

export async function fetchFileForViewer(uri: string): Promise<FileViewerLoad> {
  const res = await fetch(fsFileProxyUrl(uri))
  const ct = res.headers.get("content-type") ?? ""
  if (!res.ok) throw new Error(`${res.status} ${res.url}`)
  if (isRenderableText(ct)) {
    return { kind: "text", contentType: ct, text: await res.text() }
  }
  return { kind: "blob", contentType: ct, blob: await res.blob() }
}
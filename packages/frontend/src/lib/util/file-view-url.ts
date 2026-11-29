import { beUrl } from "./be-url"

const PROXY_PATH = "/api/fs/file"

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\")
}

/** Match the file proxy's decoding and POSIX/Windows absolute path rules. */
export function readLocalFilePath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null
  try {
    const path = decodeURIComponent(uri.slice("file://".length))
    return isAbsolutePath(path) && !path.includes("\0") ? path : null
  } catch {
    return null
  }
}

export function localFileUri(value: string): string | null {
  if (readLocalFilePath(value) !== null) return value
  if (!isAbsolutePath(value) || value.includes("\0")) return null
  return `file://${encodeURI(value).replaceAll("?", "%3F").replaceAll("#", "%23")}`
}

export function buildFileViewHref(uri: string): string {
  return `/view/file?${new URLSearchParams({ uri })}`
}

export function buildFileProxyUrl(uri: string): string {
  return beUrl(`${PROXY_PATH}?${new URLSearchParams({ uri })}`)
}

function readSingleUri(params: URLSearchParams): string | null {
  const values = params.getAll("uri")
  return values.length === 1 ? (values[0] ?? null) : null
}

export function readFileViewUri(search: string): string | null {
  try {
    decodeURIComponent(search)
    const uri = readSingleUri(new URLSearchParams(search))
    return uri !== null && readLocalFilePath(uri) !== null ? uri : null
  } catch {
    return null
  }
}

export function fileLinkOrigins(documentUrl: URL): string[] {
  const origins = [documentUrl.origin]
  try {
    origins.push(new URL(beUrl("/"), documentUrl).origin)
  } catch {
    // A malformed backend setting does not affect same-origin links.
  }
  return origins
}

export function readLocalFileFromProxyHref(
  href: string,
  trustedOrigins: readonly string[],
): string | null {
  const relative = href.startsWith(`${PROXY_PATH}?`)
  if (!relative && !/^https?:\/\/[^/?#]+\/api\/fs\/file\?/i.test(href)) return null

  try {
    const url = new URL(href, trustedOrigins[0])
    if (
      url.pathname !== PROXY_PATH ||
      url.username ||
      url.password ||
      !trustedOrigins.includes(url.origin)
    )
      return null
    decodeURIComponent(url.search)
    const uri = readSingleUri(url.searchParams)
    return uri === null ? null : localFileUri(uri)
  } catch {
    return null
  }
}

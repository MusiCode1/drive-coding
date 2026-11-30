import { Buffer } from "node:buffer"
import type { Context } from "hono"
import { CONNECTION_ID_HEADER, VIEWER_ID_HEADER } from "./connection-id.js"

export type ViewerIdInput = {
  query: URLSearchParams
  header(name: string): string | undefined
  rawHeaders?: readonly string[]
  legacyQuery: string | undefined
  transport: "http" | "ws"
}

type ViewerIdResult =
  | { ok: true; viewerId: string; responseHeader: typeof VIEWER_ID_HEADER }
  | { ok: true; viewerId: string | undefined; responseHeader: typeof CONNECTION_ID_HEADER }
  | { ok: false }

export const INVALID_VIEWER_ID = { error: "invalid or conflicting viewer ID" }

function headerValues(input: ViewerIdInput, name: string): string[] {
  const values: string[] = []
  const raw = input.rawHeaders ?? []
  for (let i = 0; i < raw.length; i += 2) {
    const value = raw[i + 1]
    if (raw[i]?.toLowerCase() === name.toLowerCase() && value !== undefined) {
      // HTTP parsers normalize optional header whitespace before delivery.
      values.push(value.replace(/^[ \t]+|[ \t]+$/g, ""))
    }
  }
  if (values.length > 0) return values
  const value = input.header(name)
  return value === undefined ? [] : [value]
}

export function readViewerId(input: ViewerIdInput): ViewerIdResult {
  const canonical = [...input.query.getAll("viewerId"), ...headerValues(input, VIEWER_ID_HEADER)]
  const viewerId = canonical[0]
  if (viewerId === undefined) {
    const legacyId =
      input.transport === "ws"
        ? input.legacyQuery
        : input.header(CONNECTION_ID_HEADER) || input.legacyQuery || undefined
    return { ok: true, viewerId: legacyId, responseHeader: CONNECTION_ID_HEADER }
  }

  // Reject combined headers and bytes that cannot round-trip in SSE response headers.
  if (
    !viewerId ||
    /[^\x20-\x7e\xa0-\xff]/.test(viewerId) ||
    viewerId.includes(",") ||
    viewerId.startsWith(" ") ||
    viewerId.endsWith(" ")
  ) {
    return { ok: false }
  }
  const candidates = [
    ...canonical,
    ...input.query.getAll("connectionId"),
    ...headerValues(input, CONNECTION_ID_HEADER),
  ]
  if (!candidates.every((value) => value === viewerId)) return { ok: false }

  // Bun may decode a Latin-1 query ID into a wide string that Headers rejects.
  // Rebuild its bytes after validation to keep the same value on both runtimes.
  const headerValue = /[^\x20-\x7e]/.test(viewerId)
    ? Buffer.from(viewerId, "latin1").toString("latin1")
    : viewerId
  return { ok: true, viewerId: headerValue, responseHeader: VIEWER_ID_HEADER }
}

export function readHttpViewerId(c: Context): ViewerIdResult {
  // @hono/node-server supplies the incoming message on both Node and Bun.
  const env: { incoming?: { rawHeaders?: string[] } } | undefined = c.env
  return readViewerId({
    query: new URL(c.req.url).searchParams,
    header: (name) => c.req.header(name),
    rawHeaders: env?.incoming?.rawHeaders,
    legacyQuery: c.req.query("connectionId"),
    transport: "http",
  })
}

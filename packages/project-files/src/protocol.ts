import { type } from "arktype"
import { MAX_DECODED_PATH_BYTES } from "./limits.js"

export const browseRequestSchema = type({
  op: "'browse'",
  path: "string",
  "showHidden?": "boolean",
})

export const statRequestSchema = type({
  op: "'stat'",
  path: "string",
})

export const readRequestSchema = type({
  op: "'read'",
  path: "string",
  "mode?": "'default' | 'audio'",
  "start?": "number",
  "endInclusive?": "number",
})

export const filesRequestSchema = browseRequestSchema.or(statRequestSchema).or(readRequestSchema)

export function pathByteLength(path: string): number {
  return Buffer.byteLength(path, "utf8")
}

export function assertDecodedPath(path: string): string | undefined {
  if (!path.startsWith("/")) return "path must be absolute"
  if (pathByteLength(path) > MAX_DECODED_PATH_BYTES) return "path too large"
  return undefined
}
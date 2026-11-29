export const MAX_JSON_BODY_BYTES = 16 * 1024
export const MAX_DECODED_PATH_BYTES = 4 * 1024
export const MAX_ENTRY_NAME_BYTES = 255
export const MAX_BROWSE_ENTRIES = 1_000
export const MAX_BROWSE_JSON_BYTES = 512 * 1024
export const MAX_CONCURRENT_OPS = 8
export const CONNECT_TIMEOUT_MS = 5_000
export const READ_IDLE_TIMEOUT_MS = 15_000
export const MAX_STREAM_MS = 5 * 60 * 1000
export const READ_CHUNK_BYTES = 64 * 1024
export const MAX_TEXT_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_AUDIO_FULL_BYTES = 32 * 1024 * 1024
export const MAX_AUDIO_RANGE_FILE_BYTES = 512 * 1024 * 1024

/** Blocked service paths for dc-files (prefix `*` = glob prefix). */
export const DEFAULT_BLOCKED_SERVICE_PATHS: readonly string[] = [
  "/shared/control",
  "/shared/acp",
  "/run/dc-*",
  "/run/dc-launcher/creds",
]

export function isBlockedServicePath(
  real: string,
  blocked: readonly string[] | undefined,
): boolean {
  if (blocked === undefined || blocked.length === 0) return false
  for (const pattern of blocked) {
    if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1)
      if (real === prefix.slice(0, -1) || real.startsWith(prefix)) return true
      continue
    }
    if (real === pattern || real.startsWith(`${pattern}/`)) return true
  }
  return false
}
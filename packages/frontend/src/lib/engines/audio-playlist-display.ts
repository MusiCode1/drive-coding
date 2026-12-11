import type { PlaylistDebugInfo } from "$lib/debug/playback-registry"
import type { PlaylistItem, SkipEvent, SkipReason } from "./audio-playlist.svelte"

export function lastPlayedIndex(items: readonly PlaylistItem[]): number {
  return items.findLastIndex((item) => item.state === "done" || item.state === "playing")
}

export function summarizePlaylist(
  items: readonly PlaylistItem[],
  skips: readonly SkipEvent[],
): Pick<PlaylistDebugInfo, "byState" | "skipsByReason" | "recentSkips"> {
  const byState: Record<string, number> = {}
  for (const { state } of items) byState[state] = (byState[state] ?? 0) + 1
  const skipsByReason: Record<string, number> = {}
  for (const { reason } of skips) skipsByReason[reason] = (skipsByReason[reason] ?? 0) + 1
  const recentSkips = skips.slice(-5).map((e) => `${e.reason}:${e.segmentId.slice(0, 8)}`)
  return { byState, skipsByReason, recentSkips }
}

export function recordPlaylistSkip(
  item: PlaylistItem,
  reason: SkipReason,
  log: SkipEvent[],
  logLimit: number,
  context: SkipEvent["context"],
): void {
  if (item.skipReason !== undefined) return
  item.state = "skipped"
  item.skipReason = reason
  item.skippedAt = Date.now()
  item.reconsiderable = reason === "reserve-timeout"

  const { segmentId, bubbleId } = item
  log.push({ at: item.skippedAt, segmentId, bubbleId, reason, context })
  if (log.length > logLimit) log.shift()
  const line = `[playlist] skip ${reason} seg=${segmentId.slice(0, 8)} bubble=${bubbleId.slice(0, 8)} cursor=${context.cursor}/${context.items} lastPlayed=${context.lastPlayed}`
  if (reason === "orphan-behind-cursor") console.warn(line)
  else console.info(line)
}

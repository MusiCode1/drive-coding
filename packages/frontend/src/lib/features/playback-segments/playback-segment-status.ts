import type { TtsRequestProgress } from "@drive-coding/core/voice/tts-types"
import type { PlaylistItem } from "$lib/engines/audio-playlist.svelte"

export type PlaybackSegmentStatus = TtsRequestProgress | "queued"

export function segmentStatus(item: PlaylistItem): PlaybackSegmentStatus {
  const progress = item.display?.progress
  if (progress && progress !== "queued") return progress

  switch (item.state) {
    case "error":
      return "failed"
    case "skipped":
      return "cancelled"
    case "ready":
    case "playing":
    case "done":
      return progress ?? "complete"
    default:
      return "queued"
  }
}

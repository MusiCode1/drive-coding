import type { PlaylistItem } from "$lib/engines/audio-playlist.svelte"
import type { PlaybackRequestProgress } from "$lib/engines/playback-request-observation"

export type PlaybackSegmentStatus = PlaybackRequestProgress

export function segmentStatus(
  state: PlaylistItem["state"],
  progress?: PlaybackRequestProgress,
): PlaybackSegmentStatus {
  if (state === "skipped") return "cancelled"
  if (progress && progress !== "queued") return progress

  switch (state) {
    case "error":
      return "failed"
    case "ready":
    case "playing":
    case "done":
      return "complete"
    default:
      return "queued"
  }
}

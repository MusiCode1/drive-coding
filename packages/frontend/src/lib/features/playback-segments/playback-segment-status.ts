import type { PlaybackRequestProgress } from "@drive-coding/voice-kit/playback-request-observation"
import type { PlaylistItem } from "$lib/engines/audio-playlist.svelte"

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

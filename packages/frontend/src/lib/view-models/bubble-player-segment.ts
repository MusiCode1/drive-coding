import type { TtsProvider } from "@drive-coding/core/voice/tts-types"
import type { AudioPlaylist } from "$lib/engines/audio-playlist.svelte"
import { requestPlaybackAudio } from "$lib/engines/request-playback-audio"
import type { TtsPlaybackCycle } from "$lib/engines/tts-request-queue"
import type { PlaybackSegmentDisplay } from "$lib/features/playback-segments/playback-segment-display.svelte"
import type { Settings } from "./settings.svelte"

export type BubblePlaybackDeps = {
  cycle: TtsPlaybackCycle
  playlist: AudioPlaylist
  settings: Settings
  provider: TtsProvider
  voiceId: string
  modelId: string | undefined
}

type Segment = { id: string; display: PlaybackSegmentDisplay; generation: number }

export async function fetchBubblePlaybackSegment(
  segment: Segment,
  abort: AbortController,
  { playlist, settings, provider, voiceId, modelId, cycle }: BubblePlaybackDeps,
): Promise<void> {
  const generation = ++segment.generation
  try {
    await requestPlaybackAudio(
      playlist.ttsRequests,
      segment,
      provider,
      {
        text: segment.display.text,
        voiceId,
        modelId,
        signal: abort.signal,
        directing: { pace: settings.geminiPace, tone: settings.geminiTone },
      },
      cycle,
      settings.showPlaybackSegments,
      (stream, attempt) =>
        playlist.prepareSegmentForBubble(segment.id, stream, attempt, { format: provider.format }),
    )
    if (segment.generation === generation) playlist.markReady(segment.id)
  } catch (error) {
    if (segment.generation !== generation) return
    if (abort.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      playlist.markAbandoned(segment.id)
    } else {
      playlist.markError(segment.id)
    }
  }
}

import type { TtsProvider } from "@drive-coding/core/voice/tts-types"
import type { AudioPlaylist } from "$lib/engines/audio-playlist.svelte"
import type { PlaybackSegmentDisplay } from "$lib/features/playback-segments/playback-segment-display.svelte"
import type { Settings } from "./settings.svelte"

type BubblePlaybackDeps = {
  playlist: AudioPlaylist
  settings: Settings
  provider: TtsProvider
  voiceId: string
  modelId: string | undefined
}

export async function fetchBubblePlaybackSegment(
  { id, display }: { id: string; display: PlaybackSegmentDisplay },
  abort: AbortController,
  { playlist, settings, provider, voiceId, modelId }: BubblePlaybackDeps,
): Promise<void> {
  try {
    abort.signal.throwIfAborted()
    const stream = await provider.synthesize({
      text: display.text,
      voiceId,
      modelId,
      signal: abort.signal,
      directing: { pace: settings.geminiPace, tone: settings.geminiTone },
      onProgress: display.begin(
        display.text,
        settings.showPlaybackSegments && provider.format === "mp3",
      ),
    })
    await playlist.prepareSegmentForBubble(id, stream, abort, { format: provider.format })
    playlist.markReady(id)
  } catch {
    if (abort.signal.aborted) playlist.markAbandoned(id)
    else playlist.markError(id)
  }
}

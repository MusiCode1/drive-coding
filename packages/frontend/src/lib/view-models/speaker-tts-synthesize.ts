/**
 * speaker-tts-synthesize.ts — resolve + synthesize TTS for a Speaker segment job.
 *
 * tts-model-choice: חילוץ מ-speaker.svelte.ts (#fetchJob) לכיווץ ratchet.
 */

import { cacheKeyFor } from "@drive-coding/core/voice/cache-key"
import type { SpeechPace, SpeechTone } from "@drive-coding/core/voice/tts-types"
import { resolveTts, type TtsModelPreferences } from "../adapters/voice/tts-resolve"
import type { SegmentOpts } from "../engines/audio-sink"
import { requestPlaybackAudio } from "../engines/request-playback-audio"
import type { TtsPlaybackCycle, TtsRequestQueue } from "../engines/tts-request-queue"
import type { PlaybackSegmentDisplay } from "../features/playback-segments/playback-segment-display.svelte"
import { ttsCapabilities } from "./capabilities.svelte"

export type SpeakerTtsSynthInput = {
  ttsProvider: "elevenlabs" | "google"
  voiceId: string
  geminiVoice: string
  models: TtsModelPreferences
  geminiPace: SpeechPace
  geminiTone: SpeechTone
  text: string
  messageId: string | null
  signal: AbortSignal
  cycle: TtsPlaybackCycle
  requests: TtsRequestQueue
  item: { id: string; display: PlaybackSegmentDisplay }
  showProviderProgress: boolean
  prepare: (
    stream: ReadableStream<Uint8Array>,
    attempt: AbortController,
    meta: SegmentOpts,
  ) => Promise<void>
}

export async function synthesizeSpeakerSegment(input: SpeakerTtsSynthInput): Promise<boolean> {
  const { provider, voiceId, modelId } = resolveTts(
    input.ttsProvider,
    input.voiceId,
    input.geminiVoice,
    input.models,
  )
  if (!ttsCapabilities.isAvailable(input.ttsProvider)) {
    return false
  }
  const textHash = await cacheKeyFor(input.text, voiceId, modelId)
  await requestPlaybackAudio(
    input.requests,
    input.item,
    provider,
    {
      text: input.text,
      voiceId,
      modelId,
      messageId: input.messageId,
      signal: input.signal,
      directing: { pace: input.geminiPace, tone: input.geminiTone },
    },
    input.cycle,
    input.showProviderProgress,
    (stream, attempt) =>
      input.prepare(stream, attempt, {
        messageId: input.messageId,
        textHash,
        format: provider.format,
      }),
  )
  return true
}

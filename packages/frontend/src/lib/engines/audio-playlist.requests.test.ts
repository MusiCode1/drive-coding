import { TtsRequestFailure } from "@drive-coding/voice-kit/tts-request-failure"
import { expect, test, vi } from "vitest"
import { elevenLabsTts } from "$lib/adapters/voice/tts"
import { DEFAULT_ELEVENLABS_TTS_MODEL } from "$lib/adapters/voice/tts-resolve"
import { fetchBubblePlaybackSegment } from "$lib/view-models/bubble-player-segment"
import { Settings } from "$lib/view-models/settings.svelte"
import { synthesizeSpeakerSegment } from "$lib/view-models/speaker-tts-synthesize"
import { AudioPlaylist } from "./audio-playlist.svelte"
import type { AudioSink } from "./audio-sink"

test("a provider hold from Speaker blocks explicit bubble playback on the same playlist", async () => {
  const sink: AudioSink = {
    prepareSegment: vi.fn(async (_id, stream) => {
      await new Response(stream).arrayBuffer()
    }),
    play: vi.fn(async () => {}),
    cancel: vi.fn(),
    clear: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }
  const playlist = new AudioPlaylist(sink)
  const settings = new Settings()
  const controller = new AbortController()
  const failure = new TtsRequestFailure("quota-exhausted", 429, 30_000)
  const synthesize = vi.spyOn(elevenLabsTts, "synthesize").mockRejectedValue(failure)
  try {
    playlist.reserve("auto", { seq: 1, segmentIndex: 0 }, "agent")
    await expect(
      synthesizeSpeakerSegment({
        ttsProvider: "elevenlabs",
        voiceId: "voice",
        geminiVoice: "Kore",
        models: {},
        geminiPace: "normal",
        geminiTone: "neutral",
        text: "Automatic narration",
        messageId: null,
        signal: controller.signal,
        cycle: { kind: "automatic" },
        requests: playlist.ttsRequests,
        segmentId: "auto",
        prepare: (stream, attempt, meta) =>
          playlist.prepareSegmentForBubble("auto", stream, attempt, meta),
      }),
    ).rejects.toBe(failure)
    // Switching playback cancels pending requests while preserving the provider hold.
    playlist.stop()
    playlist.reserve("manual", { seq: 2, segmentIndex: 0 }, "agent")
    await fetchBubblePlaybackSegment(
      { id: "manual", text: "Explicit replay", generation: 0 },
      controller,
      {
        playlist,
        settings,
        provider: elevenLabsTts,
        voiceId: "voice",
        modelId: DEFAULT_ELEVENLABS_TTS_MODEL,
        cycle: { kind: "explicit" },
      },
    )
    expect(synthesize).toHaveBeenCalledTimes(1)
    expect(sink.prepareSegment).not.toHaveBeenCalled()
  } finally {
    playlist.stop()
    synthesize.mockRestore()
  }
})

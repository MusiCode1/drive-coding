import { vi } from "vitest"
import type { VoiceLogger } from "../../src/voice-logger"

export function mockVoiceLogger() {
  return {
    liveInfo: vi.fn<VoiceLogger["liveInfo"]>(),
    liveNoteAction: vi.fn<VoiceLogger["liveNoteAction"]>(),
    liveNoteAudioOut: vi.fn<VoiceLogger["liveNoteAudioOut"]>(),
    liveNoteInbound: vi.fn<VoiceLogger["liveNoteInbound"]>(),
    liveNotePausedFrame: vi.fn<VoiceLogger["liveNotePausedFrame"]>(),
    liveNoteSessionStarted: vi.fn<VoiceLogger["liveNoteSessionStarted"]>(),
    liveNoteTranscript: vi.fn<VoiceLogger["liveNoteTranscript"]>(),
    liveResetCounters: vi.fn<VoiceLogger["liveResetCounters"]>(),
    liveSetPaused: vi.fn<VoiceLogger["liveSetPaused"]>(),
    liveSetState: vi.fn<VoiceLogger["liveSetState"]>(),
    liveWarn: vi.fn<VoiceLogger["liveWarn"]>(),
  } satisfies VoiceLogger
}

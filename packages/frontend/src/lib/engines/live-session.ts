import { LiveSessionEngine as SharedLiveSessionEngine } from "@drive-coding/voice-kit/live-session"
import * as liveLog from "../util/live-log"

export type {
  LiveConnector,
  LiveSessionState,
  LiveSpeechFilter,
  LiveTranscriptEntry,
} from "@drive-coding/voice-kit/live-session"

export class LiveSessionEngine extends SharedLiveSessionEngine {
  constructor(deps: ConstructorParameters<typeof SharedLiveSessionEngine>[0]) {
    super(deps, liveLog)
  }
}

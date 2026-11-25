import type { MessageKey } from "@drive-coding/core/i18n"
import { formatContextLostNotice } from "@drive-coding/core/voice/live-connection-prompt"
import type { CuesEngine } from "../engines/cues"
import type { LiveSessionEngine } from "../engines/live-session"

export function wireConnectionEvents(
  engine: Pick<LiveSessionEngine, "on">,
  deps: {
    injectSeed(): void
    sendContext: LiveSessionEngine["sendContext"]
    setError(key: MessageKey): void
    setPaused(paused: boolean): void
    cues?: Pick<CuesEngine, "play">
  },
): void {
  engine.on("reconnected", ({ resumed }) => {
    if (resumed) return
    deps.injectSeed()
    deps.sendContext(formatContextLostNotice(), "speakable")
  })
  engine.on("connection_lost", () => {
    deps.setPaused(false)
    deps.setError("live.error.dropped")
    deps.cues?.play("error")
  })
}

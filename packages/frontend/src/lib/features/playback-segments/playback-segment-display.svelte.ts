import type { TtsRequestProgress } from "@drive-coding/core/voice/tts-types"

/** Status for one playlist entry. A newer attempt promptly supersedes an older stream. */
export class PlaybackSegmentDisplay {
  text = $state("")
  progress = $state<TtsRequestProgress | "queued" | undefined>("queued")
  #attempt = 0

  constructor(text: string) {
    this.text = text
  }

  begin(text: string, trackRequest: boolean): ((progress: TtsRequestProgress) => void) | undefined {
    this.text = text
    const attempt = ++this.#attempt
    this.progress = trackRequest ? "queued" : undefined
    if (!trackRequest) return undefined
    return (progress) => {
      if (attempt === this.#attempt) this.progress = progress
    }
  }
}

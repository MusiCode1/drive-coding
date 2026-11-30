import type { TtsRequestProgress } from "@drive-coding/core/voice/tts-types"

/** Status for one playlist entry. A newer attempt promptly supersedes an older stream. */
export class PlaybackSegmentDisplay {
  text = $state("")
  progress = $state<TtsRequestProgress | "queued" | undefined>("queued")
  retryAt = $state<number>()
  #attempt = 0

  constructor(text: string) {
    this.text = text
  }

  begin(text: string): (progress: TtsRequestProgress | "queued", retryAt?: number) => void {
    this.text = text
    const attempt = ++this.#attempt
    this.progress = "queued"
    this.retryAt = undefined
    return (progress, retryAt) => {
      if (attempt !== this.#attempt) return
      this.progress = progress
      this.retryAt = retryAt
    }
  }
}

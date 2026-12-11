import { toSpeakable } from "@drive-coding/core/voice/speakable"
import type { Bubble } from "$lib/types/bubble"
import type { speechLabels } from "./speech-labels"

export type BubbleState = {
  processedSegments: number
  /** טקסט **גולמי** שטרם עובר. לעולם לא מכיל תוצר של `toSpeakable`. */
  buffer: string
  /** טקסט **מעובד** שטרם השלים משפט. לעולם לא מעובד שוב. */
  speakPending: string
}

/** Drain the remaining text from the ending turn in bubble insertion order. */
export function* drainSpeakerTails(
  states: ReadonlyMap<string, BubbleState>,
  bubbles: readonly Bubble[],
  labels: ReturnType<typeof speechLabels>,
  speakThoughts: boolean,
) {
  for (const [bubbleId, state] of states) {
    if (state.buffer.trim().length === 0 && state.speakPending.trim().length === 0) continue
    const bubble = bubbles.find((candidate) => candidate.id === bubbleId)
    if (bubble?.kind !== "message" && bubble?.kind !== "thought") continue
    // Keep whitespace between the previously processed text and the last raw fragment.
    const text =
      bubble.kind === "thought" && !speakThoughts
        ? ""
        : (state.speakPending + toSpeakable(state.buffer, labels, { stream: true })).trim()
    state.buffer = ""
    state.speakPending = ""
    if (text) yield { bubble, text }
  }
}

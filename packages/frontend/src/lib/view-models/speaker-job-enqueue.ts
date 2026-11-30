/**
 * speaker-job-enqueue.ts — create pending TTS jobs + enqueue observability ring.
 *
 * tts-model-choice: חילוץ מ-speaker.svelte.ts (#enqueue, tool job creation).
 */

import type { OrderKey } from "@drive-coding/core/voice/tts-queue"
import { safeUUID } from "$lib/util/uuid"
import { PlaybackSegmentDisplay } from "$lib/features/playback-segments/playback-segment-display.svelte"

export type TtsJobStatus = "pending" | "fetching" | "ready" | "error" | "stale"

/** תוצאת #fetchJob — כל מסלול חייב לדווח (אין return שקט). */
export type FetchOutcome =
  | { kind: "ready" }
  /** ננטש ביוזמת הפלייליסט (ניווט/עצירה) — הפריט נשאר reserved וניתן לשחזור. */
  | { kind: "abandoned" }
  /** כשל אמיתי — markError, הפריט מדולג. */
  | { kind: "error"; reason: "narration-null" | "provider-unavailable" | "synthesize-failed" }

export type TtsJob = {
  segmentId: string
  display: PlaybackSegmentDisplay
  kind: "message" | "thought" | "tool" // slice 22: הוסף "tool"
  messageId: string | null
  text: string
  status: TtsJobStatus
  abort: AbortController
  /** Slice 4: מזהה בועה, בשימוש jobs של מחשבות לכתיבת טקסט מתורגם חזרה. */
  bubbleId?: string
  // ─── slice 22 ───
  orderKey: OrderKey // (seq, segmentIndex)
  /** ל-tool: toolCallId לכתיבת narration חזרה לבועה אחרי ה-fetch. */
  toolCallId?: string
}

export function createMessageThoughtJob(
  kind: "message" | "thought",
  messageId: string | null,
  text: string,
  bubbleId: string | undefined,
  orderKey: OrderKey,
): { job: TtsJob; bid: string } {
  const bid = bubbleId ?? messageId ?? safeUUID()
  const segmentId = safeUUID()
  return {
    bid,
    job: {
      segmentId,
      display: new PlaybackSegmentDisplay(text),
      kind,
      messageId,
      text,
      status: "pending",
      abort: new AbortController(),
      bubbleId,
      orderKey,
    },
  }
}

export function createToolJob(bubbleId: string, toolCallId: string, orderKey: OrderKey): TtsJob {
  return {
    segmentId: safeUUID(),
    display: new PlaybackSegmentDisplay(""),
    kind: "tool",
    messageId: null,
    text: "",
    status: "pending",
    abort: new AbortController(),
    bubbleId,
    toolCallId,
    orderKey,
  }
}

export function recordEnqueueObservability(
  recentTexts: string[],
  recentSources: string[],
  text: string,
  bubbleId: string | undefined,
): void {
  recentTexts.push(text.slice(0, 60))
  if (recentTexts.length > 8) recentTexts.shift()
  if (bubbleId !== undefined) {
    recentSources.push(bubbleId)
    if (recentSources.length > 8) recentSources.shift()
  }
}

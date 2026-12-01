/**
 * tts.ts — המרת טקסט לדיבור (TTS) בהזרמה דרך ElevenLabs (קריאת fetch ישירה דרך הפרוקסי ב-BE).
 *
 * החבילה @ai-sdk/elevenlabs לא תומכת בהזרמה — לכן משתמשים ב-fetch ישיר.
 * כותרות (Headers): ה-xi-api-key הוא פלייסיהולדר — OneCLI מזריק את המפתח האמיתי בפרוקסי.
 *
 * eleven_v3 הוא ברירת-המחדל; עברית נמדדה ב-v3 (learnings 2026-05-13). v4/v4_turbo — לא נמדדו.
 * מחזיר ReadableStream<Uint8Array> עבור שימוש ב-MediaSource.
 *
 * timeout: withTimeout עוטף רק את ה-fetch (connect/first-response).
 * ברגע שה-response מגיע (headers), ה-timeout הסתיים והטיימר נוקה.
 * ה-stream (response.body) מוחזר אחרי כן ונצרך ע"י Speaker — לא נקטע ע"י ה-timeout.
 *
 * V3: ElevenLabs נחשף כ-elevenLabsTts: TtsProvider (כלל זהב #5 — synthesizeStreaming הוסר).
 */

import { withTimeout } from "@drive-coding/core/async/with-timeout"
import type { TtsProvider, TtsRequest } from "@drive-coding/core/voice/tts-types"
import { classifyTtsFailure } from "$lib/engines/tts-request-failure"
import { beUrl } from "$lib/util/be-url"
import { ttsCacheHeaders } from "./cache-headers"
import { notifyTtsProgress, observeTtsResponse } from "./tts-response-progress"

const TTS_CONNECT_TIMEOUT_MS = 10000

export const elevenLabsTts: TtsProvider = {
  format: "mp3",
  synthesize(req: TtsRequest): Promise<ReadableStream<Uint8Array>> {
    return requestAudio(req).catch((error) => {
      if (req.onProgress)
        notifyTtsProgress(req.onProgress, req.signal?.aborted ? "cancelled" : "failed")
      throw error
    })
  },
}

async function requestAudio(req: TtsRequest): Promise<ReadableStream<Uint8Array>> {
  // ברירת-מחדל eleven_v3; עברית נמדדה שם — v4/v4_turbo לא נמדדו (tts-model-choice)
  const modelId = req.modelId ?? "eleven_v3"

  // משלב slice 24 (x-cache-key דרך cacheHeaders) עם review-fixes-2 (withTimeout):
  const cacheHeaders = await ttsCacheHeaders(req.text, req.voiceId, modelId, req.messageId ?? null)

  // withTimeout עוטף את ה-fetch בלבד (connect + קבלת headers).
  // ברגע ש-response מגיע, withTimeout resolve וה-timer נוקה (clearTimeout ב-finally).
  // ה-stream (response.body) מוחזר אחרי כן — לא מושפע מה-timeout.
  const response = await withTimeout(
    async (s) => {
      req.signal?.throwIfAborted()
      if (req.onProgress) notifyTtsProgress(req.onProgress, "sent")
      return fetch(beUrl(`/proxy/elevenlabs/v1/text-to-speech/${req.voiceId}/stream`), {
        method: "POST",
        headers: {
          "xi-api-key": "browser-placeholder", // הפרוקסי של OneCLI מחליף במפתח האמיתי
          "content-type": "application/json",
          accept: "audio/mpeg",
          ...cacheHeaders,
        },
        body: JSON.stringify({
          text: req.text,
          model_id: modelId,
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
        signal: s,
      })
    },
    TTS_CONNECT_TIMEOUT_MS,
    { signal: req.signal, label: "tts-connect" },
  )

  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw classifyTtsFailure(
      `TTS failed: ${response.status} ${body}`,
      response.status,
      response.headers?.get("retry-after"),
    )
  }
  if (!response.body) {
    throw new Error("TTS: no body in response")
  }

  // response.body נצרך אחרי שה-withTimeout הסתיים — הזרמה לא נקטעת
  return req.onProgress
    ? observeTtsResponse(
        response.body,
        req.onProgress,
        response.headers.get("x-cache") === "hit",
        req.signal,
      )
    : response.body
}

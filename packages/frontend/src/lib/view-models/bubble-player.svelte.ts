/**
 * BubblePlayer — VM (entity) להשמעת בועה בודדת.
 *
 * toggle(bubbleId) — לחיצה שנייה על אותה בועה עוצרת.
 * guard: no-op אם session.turnState !== "idle" (לא להשמיע בזמן שהסוכן עונה) — §9 Q3.
 * user bubble → playUserRecording (דרך <audio>).
 * message/thought → אם הבועה כבר בפלייליסט → jumpToBubble;
 *                   אחרת (היסטוריה) → split + reserveFromText לכל משפט → jumpToBubble.
 * tool bubble → אין ▶.
 *
 * ─── A4 Commit 3 ───
 * איחוד עם AudioPlaylist המשותף (מ-Commit 2):
 *   - #sink הפרטי הוסר — TTS דרך playlist.#audioStream (sharedAudioStream מ-+layout)
 *   - reserveFromText: reserve→prepareSegment→markReady ב-playlist
 *   - stop() מאצילה ל-playlist.stop() במקום #sink.cancel()
 *
 * BUG-1 carry: bubbles ready-שלא-נוגנו-חי (state=ready/reserved) חשופות לניווט
 *   (jumpToBubble) — לא מניחים שכל פריט מאחורי cursor=done.
 *
 * אין $effect — toggle הוא method ישיר (§8.10).
 */

import { splitIntoSentences } from "@drive-coding/core/voice/sentence-boundary"
import { toSpeakable } from "@drive-coding/core/voice/speakable"
import type { OrderAllocator } from "@drive-coding/core/voice/tts-queue"
import { playUserRecording } from "$lib/adapters/voice/play-bubble"
import { resolveTts } from "$lib/adapters/voice/tts-resolve"
import type { AudioPlaylist, SegmentOwner } from "$lib/engines/audio-playlist.svelte"
import { PlaybackSegmentDisplay } from "$lib/features/playback-segments/playback-segment-display.svelte"
import type { Bubble } from "$lib/types/bubble"
import { safeUUID } from "$lib/util/uuid"
import type { AgentSession } from "./agent-session.svelte"
import { fetchBubblePlaybackSegment } from "./bubble-player-segment"
import { ttsCapabilities } from "./capabilities.svelte"
import type { Settings } from "./settings.svelte"
import { speechLabels } from "./speech-labels"

// ─── קבועים לחיתוך משפטים (זהה ל-Speaker) ──────────────────────────────────
const MIN_CHARS = 20
const MAX_CHARS = 200

export class BubblePlayer implements SegmentOwner {
  playingBubbleId: string | null = $state(null)

  readonly #session: AgentSession
  readonly #settings: Settings
  /** A4: פלייליסט משותף עם Speaker. */
  readonly #playlist: AudioPlaylist
  #audioEl: HTMLAudioElement | null = null
  #abortCtrl: AbortController | null = null
  /** A4: OrderAllocator לסגמנטים שלנו — seq נפרד מ-Speaker. */
  readonly #orderAlloc: OrderAllocator
  readonly #refetchBySegment = new Map<string, () => void>()

  constructor(opts: {
    session: AgentSession
    settings: Settings
    playlist: AudioPlaylist
    orderAlloc: OrderAllocator
  }) {
    this.#orderAlloc = opts.orderAlloc
    this.#session = opts.session
    this.#settings = opts.settings
    this.#playlist = opts.playlist
  }

  /**
   * לחיצה שנייה על אותה בועה → עוצר. אחרת מנגן.
   * no-op אם turnState !== "idle" (§9 Q3 — שמור guard כמו היום).
   */
  #bubbleHasPlayableItems(bubbleId: string): boolean {
    return this.#playlist.items.some(
      (it) =>
        it.bubbleId === bubbleId &&
        (it.state === "ready" ||
          it.state === "playing" ||
          it.state === "done" ||
          (it.state === "reserved" && it.needsRefetch === true)),
    )
  }

  toggle(bubbleId: string): void {
    // no-op אם הסוכן עדיין עונה (§9 Q3)
    if (this.#session.turnState !== "idle") return

    // לחיצה שנייה על אותה בועה → עצור
    if (this.playingBubbleId === bubbleId) {
      this.stop()
      return
    }

    // מצא את הבועה
    const bubble = this.#session.bubbles.find((b: Bubble) => b.id === bubbleId)
    if (!bubble) return

    // tool bubble — אין ▶
    if (bubble.kind === "tool") return

    if (bubble.kind === "user") {
      // ענף user-recording — לא נכנס לפלייליסט (§2 scope: future)
      this.stop()
      this.playingBubbleId = bubbleId
      this.#abortCtrl = new AbortController()
      const audioEl = new Audio()
      this.#audioEl = audioEl
      const cleanup = () => {
        this.playingBubbleId = null
        this.#audioEl = null
        this.#abortCtrl = null
      }
      const recordingId = bubble.recordingId
      if (!recordingId) {
        cleanup()
        return
      }
      void playUserRecording(recordingId, audioEl).then(cleanup).catch(cleanup)
      return
    }

    // message / thought — TTS דרך AudioPlaylist המשותף
    const text = bubble.segments.map((s) => s.text).join("")
    if (!text.trim()) return

    // בדוק אם הבועה כבר בפלייליסט (זרם חי / בועה שכבר נוספה)
    const alreadyInPlaylist = this.#playlist.items.some((it) => it.bubbleId === bubbleId)

    if (alreadyInPlaylist) {
      // הבועה בפלייליסט — בדוק אם הפלייליסט מנגן כרגע
      if (this.#playlist.state === "idle") {
        // carry A4 #1: playlist.state=idle + בועה בפלייליסט → jumpToBubble no-op שקט
        // אבל playingBubbleId היה מתעדכן → UI "מתנגן" בלי שמע.
        // תיקון: התחל ניגון מחדש (reserveAndPlay מחדש).
        this.stop()
        this.playingBubbleId = bubbleId
        this.#abortCtrl = new AbortController()
        void this.#reserveAndPlay(bubbleId, text, this.#abortCtrl)
      } else {
        // פלייליסט פעיל — קפוץ לבועה
        this.#playlist.jumpToBubble(bubbleId)
        this.playingBubbleId = bubbleId
      }
    } else {
      // בועה היסטורית — split + reserveFromText לכל משפט → jumpToBubble
      this.stop()
      this.playingBubbleId = bubbleId
      this.#abortCtrl = new AbortController()
      void this.#reserveAndPlay(bubbleId, text, this.#abortCtrl)
    }
  }

  /**
   * A4: on-demand TTS לבועה היסטורית.
   * split → reserve → prepareSegment → markReady לכל משפט → jumpToBubble.
   * §9 Q2 נעול: prev/jump תמיד re-fetch (cancel מוחק sink) — כאן כל הסגמנטים חדשים.
   */
  async #reserveAndPlay(bubbleId: string, text: string, abortCtrl: AbortController): Promise<void> {
    // ─── slice tts-speakable-text ───
    // ⚠️ **מסלול נפרד מה-Speaker, וצריך את הצמצום בעצמו.** ‏BubblePlayer
    // מקריא בועה **קיימת**, ולכן הוא לא עובר דרך החוצץ הזורם — ובלי השורה
    // הזו לחיצה על ▶ מאייתת קוד גם אחרי שהזרימה החיה תוקנה. נמצא בזכות
    // שאלת המשתמש ("בהשמעת הודעה קיימת זה עובד אותו דבר?").
    //
    // ⚠️ ואין כאן `splitAtOpenFence`, **במכוון**: הטקסט כאן **שלם**, ואין
    // גדר שממתינה להיסגר. החזקה כאן הייתה בולעת בלוק אחרון לתמיד.
    const speakable = toSpeakable(text, speechLabels(this.#settings.locale))
    const { sentences, remaining } = splitIntoSentences(speakable, {
      minChars: MIN_CHARS,
      maxChars: MAX_CHARS,
    })
    // אם אין משפטים (טקסט קצר) — השתמש בטקסט המלא כסגמנט אחד
    const parts =
      sentences.length > 0
        ? [...sentences, ...(remaining.trim() ? [remaining.trim()] : [])]
        : [speakable.trim()]
    // ⚠️ אותו כלל כמו ב-Speaker, בגרסת טקסט-שלם: פרגמנט קצר-מהרצפה בזנב
    // אינו נשלח לבד (Gemini לא מקריא פרגמנט כזה — נמדד). כאן אין "טקסט
    // שיבוא אחריו", ולכן הוא מצטרף ל**קודם** ולא לבא.
    if (parts.length > 1) {
      const tail = parts[parts.length - 1]
      if (tail !== undefined && tail.trim().length < MIN_CHARS) {
        parts.pop()
        parts[parts.length - 1] = `${parts[parts.length - 1]} ${tail.trim()}`
      }
    }

    // V4b: העברת geminiVoice לresolveTts (נשמר מ-dev בזמן reconcile)
    const { provider, voiceId, modelId } = resolveTts(
      this.#settings.ttsProvider,
      this.#settings.voiceId,
      this.#settings.geminiVoice,
      {
        elevenLabsModelId: this.#settings.elevenLabsModelId,
        geminiModelId: this.#settings.geminiModelId,
      },
    )
    // Commit 4 capability-gate: אל תנסה synthesize לספק לא-זמין.
    if (!ttsCapabilities.isAvailable(this.#settings.ttsProvider)) {
      console.warn("[BubblePlayer] TTS provider unavailable, skipping bubble", {
        provider: this.#settings.ttsProvider,
        bubbleId,
      })
      this.playingBubbleId = null
      return
    }

    // שלב 1: reserve כל הסגמנטים לפלייליסט (reserve-on-enqueue)
    // nav-retain: כל reserve מקבל refetch thunk עם הטקסט + provider בסקופ (finding #1)
    const deps = { playlist: this.#playlist, settings: this.#settings, provider, voiceId, modelId }
    const segments = parts.map((part) => ({
      id: safeUUID(),
      display: new PlaybackSegmentDisplay(part),
    }))
    for (const segment of segments) {
      this.#refetchBySegment.set(segment.id, () => {
        void fetchBubblePlaybackSegment(segment, new AbortController(), deps)
      })
      this.#playlist.reserve(
        segment.id,
        this.#orderAlloc.next(bubbleId),
        bubbleId,
        this,
        segment.display,
      )
    }

    const fetchPromises = segments.map((segment) =>
      fetchBubblePlaybackSegment(segment, abortCtrl, deps),
    )

    // ⚠️ **הקפיצה אחרי שיגור ה-fetches, לא לפניו.**
    //
    // 🔴 `#navigate` מסמן את פריט-היעד `needsRefetch = true` כשהוא אינו
    // שלם — וכשהקפיצה קדמה ל-fetch, הפריט **תמיד** לא היה שלם. אז
    // `#playLoop` קרא `owner.refetch()`, והמשפט הראשון סונתז **פעמיים
    // במקביל**; ה-`prepareSegment` השני פירק את הראשון — כלומר חתך את
    // המשפט באמצע מילה. אומת ב-probe של ה-review.
    this.#playlist.jumpToBubble(bubbleId)

    await Promise.allSettled(fetchPromises)
    // ⚠️ **אין כאן איפוס של `playingBubbleId`.**
    //
    // ‏`fetchPromises` הן `prepareSegment` + `markReady` — כלומר **סינתזה**,
    // לא השמעה. האיפוס כאן כיבה את חיווי-הניגון וגם את מסלול
    // "לחיצה-שנייה-עוצרת" **באמצע** ההשמעה, כי הפלייליסט רק אז מתחיל.
    // מי שמסיים באמת הוא הפלייליסט; האיפוס נשאר ל-`stop()` ולניווט.
    // ⚠️ **מנקים רק את שלנו.** גרסה קודמת קראה `#pruneRefetch(segmentIds)`
    // שמחקה כל מפתח שאינו ברשימה **שלנו** — כולל thunks שהפעלה **חדשה**
    // יותר כבר רשמה. השמעה A ואז B: הפרונינג המאוחר של A מחק את אלה של B,
    // ואז `refetch` על B הפך ל-no-op שקט → המתנה של 20 שניות → `skipped`.
    // אומת ב-code review.
    for (const { id } of segments) this.#refetchBySegment.delete(id)
  }

  /** עוצר כל ניגון פעיל. */
  refetch(segmentId: string): void {
    this.#refetchBySegment.get(segmentId)?.()
  }

  invalidate(_segmentId: string): void {
    // BubblePlayer: אין TtsJob table — invalidate הוא no-op (מונה-דור ב-playlist)
  }

  stop(): void {
    this.#playlist.stop()
    if (this.#abortCtrl) {
      this.#abortCtrl.abort()
      this.#abortCtrl = null
    }
    // ענף user-recording: <audio>.pause()
    if (this.#audioEl) {
      try {
        this.#audioEl.pause()
      } catch {
        // כבר עצור
      }
      this.#audioEl = null
    }
    this.playingBubbleId = null
  }
}

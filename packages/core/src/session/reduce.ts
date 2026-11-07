/**
 * reduce.ts — טהור. מקבל update גולמי (notification.update), מחזיר state חדש + patches.
 *
 * אסור לזרוק — update לא-תקין → {state, []} (no-op).
 * אפס IO, אפס browser globals, אפס Date.now() / crypto — ids מ-next*Seq.
 * דפוס: reducePlan (plan.ts) — הקשחה, לא חריגה.
 *
 * ─── slice session-state-reducer C1 (TDD) ───
 */
import { recordCarried } from "./carried"
import type {
  Patch,
  SessionMessage,
  SessionModes,
  SessionSegment,
  SessionState,
  SessionToolCall,
  SessionUsage,
  TurnStateValue,
} from "./types"

// ─── internal helpers ───

/** מקצה id לhודעה דטרמיניסטי: m_<seq> */
function nextMsgId(seq: number): string {
  return `m_${seq}`
}

/** Normalizes wire `cost` (object or legacy number) into SessionUsage shape; keeps prev on miss. */
function normalizeCost(raw: unknown, prev: SessionUsage["cost"]): SessionUsage["cost"] {
  if (typeof raw === "number") return { amount: raw }
  if (raw && typeof raw === "object") {
    const c = raw as { amount?: unknown; currency?: unknown }
    if (typeof c.amount === "number") {
      return {
        amount: c.amount,
        ...(typeof c.currency === "string" ? { currency: c.currency } : {}),
      }
    }
  }
  return prev
}

/** מקצה id לsegment דטרמיניסטי: s_<seq> */
function nextSegId(seq: number): string {
  return `s_${seq}`
}

/** המרה בטוחה ל-string|null — undefined → null */
function toStringOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null
}

/** Atomic extraction of provider `_meta` — no key is inspected or interpreted. */
function metaOf(u: Record<string, unknown>): Record<string, unknown> | undefined {
  const m = u._meta
  if (typeof m === "object" && m !== null && Object.keys(m).length > 0) {
    return m as Record<string, unknown>
  }
  return undefined
}

// ─── אסטרטגיית קיבוץ (מ-#appendChunk) ───

/**
 * canGroup — ניתן לקבץ chunk חדש לbubble האחרונה?
 * שכפול מדויק של הלוגיקה ב-#appendChunk:
 *   canGroup = last !== undefined && last.kind === kind
 *              && (messageId !== null ? last.messageId === messageId : last.messageId === null)
 * (kind: "user"|"thought"|"assistant")
 */
function canGroupWith(
  last: SessionMessage | undefined,
  role: "user" | "thought" | "assistant",
  messageId: string | null,
): last is SessionMessage & { role: "user" | "thought" | "assistant" } {
  if (last === undefined) return false
  if (last.role === "tool") return false
  if (last.role !== role) return false
  if (messageId !== null) {
    return last.messageId === messageId
  } else {
    return last.messageId === null
  }
}

// ─── handlers לסוגי updates ───

/**
 * מחיל חותמת-זמן ממתינה (מ-`state.messageTimestamps`) על הודעה חדשה/מעודכנת
 * לפי ה-messageId שלה, אם קיימת וההודעה עוד בלי timestamp. כך assistant שנוצר
 * **אחרי** אירוע ה-sdkMessage עדיין מקבל את הזמן. הודעות tool / messageId=null
 * מדולגות.
 */
function withPendingTs(msg: SessionMessage, state: SessionState): SessionMessage {
  if (msg.role === "tool" || msg.messageId === null || msg.timestamp !== undefined) return msg
  const ts = state.messageTimestamps?.[msg.messageId]
  return ts === undefined ? msg : { ...msg, timestamp: ts }
}

function handleTextChunk(
  state: SessionState,
  role: "user" | "thought" | "assistant",
  text: string,
  messageId: string | null,
  meta?: Record<string, unknown>,
): { state: SessionState; patches: Patch[] } {
  if (!text) return { state, patches: [] }

  let targetIdx = state.messages.length - 1
  if (messageId !== null) {
    while (targetIdx >= 0) {
      const msg = state.messages[targetIdx]
      if (msg === undefined) break
      // ‏כלי ומשתמש מדולגים **‏ללא תנאי**: ‏שניהם נושאים `messageId: null`, ‏ולכן
      // ‏תנאי-הזהות מתחת לא היה חל עליהם לעולם. ‏הם אינם חלק מההודעה הלוגית —
      // ‏הם רק נחתו בתוכה.
      //
      // ⚠️ ‏**‏המזהה הוא השומר, ‏לא המיקום.** ‏גרסה קודמת עצרה כאן על `user` ‏כדי
      // ‏להפריד שתי תשובות שביניהן שאלה — ‏וזה שבר הודעה שהשאלה נחתה **‏בתוכה**
      // ‏(‏נמדד בשער-עיניים 26/08: "‏עכשיו תיק" + "‏יית העבודה."). ‏ההפרדה נשמרת
      // ‏ב-`canGroupWith`, ‏שדורש `messageId` ‏זהה — ‏ראה הטסט
      // "different messageIds separated by a user message".
      if (msg.role === "tool") {
        targetIdx--
        continue
      }
      // ⚠️ ‏`role !== "user"` ‏כאן הוא **‏על מי שאנחנו בונים**, ‏לא על מה שמדלגים.
      // ‏בלעדיו, ‏chunks רצופים של המשתמש היו מדלגים זה מעל זה ‏ולא מתקבצים
      // (‏נתפס ב-`reduce.test.ts` — "consecutive user chunks same messageId").
      if (msg.role === "user" && role !== "user") {
        targetIdx--
        continue
      }
      if (msg.role !== role && msg.messageId === messageId) {
        targetIdx--
        continue
      }
      break
    }
  }
  const last = state.messages[targetIdx]
  const newVersion = state.version + 1

  // C1: derive turnState from content role (user_message_chunk = replay, no change)
  const newTurnState =
    role === "thought" ? "thinking" : role === "assistant" ? "responding" : state.turnState

  if (canGroupWith(last, role, messageId)) {
    // append-segment
    const seg: SessionSegment = { id: nextSegId(state.nextSegmentSeq), text }
    const patch: Patch = {
      version: newVersion,
      op: "append-segment",
      targetId: last.id,
      segment: seg,
      ...(meta !== undefined ? { meta } : {}),
    }
    // update state immutably
    const updatedMsg: SessionMessage = withPendingTs(
      { ...last, segments: [...last.segments, seg] },
      state,
    )
    const messages = [...state.messages]
    messages[targetIdx] = updatedMsg
    return {
      state: {
        ...state,
        version: newVersion,
        messages,
        nextSegmentSeq: state.nextSegmentSeq + 1,
        turnState: newTurnState,
      },
      patches: [patch],
    }
  } else {
    // ─── מיזוג dev → שרשרת ה-HTTP ───
    // dev תיקן זאת ב-4506229 בתוך AgentSession.#appendChunk, מתודה שהשרשרת
    // הסירה. הבאג עצמו נשאר: `!text` למעלה מסנן מחרוזת ריקה בלבד, ומחרוזת
    // של רווחים היא truthy — ולכן מקטע-רווחים שאי-אפשר לקבץ היה פותח בועה
    // ריקה חדשה. כאן זה גם נכון יותר מהמקור: התיקון יושב ב-core ולכן חל
    // על שני המסלולים, לא רק על ה-FE.
    if (text.trim() === "") return { state, patches: [] }

    // add-message
    const msgId = nextMsgId(state.nextMessageSeq)
    const segId = nextSegId(state.nextSegmentSeq)
    const seg: SessionSegment = { id: segId, text }
    const msg: SessionMessage = withPendingTs(
      {
        id: msgId,
        role,
        messageId,
        segments: [seg],
        ...(meta !== undefined ? { meta } : {}),
      },
      state,
    )
    const patch: Patch = { version: newVersion, op: "add-message", message: msg }
    return {
      state: {
        ...state,
        version: newVersion,
        messages: [...state.messages, msg],
        nextMessageSeq: state.nextMessageSeq + 1,
        nextSegmentSeq: state.nextSegmentSeq + 1,
        turnState: newTurnState,
      },
      patches: [patch],
    }
  }
}

function handleToolCall(
  state: SessionState,
  update: Record<string, unknown>,
): { state: SessionState; patches: Patch[] } {
  const toolCallId = update.toolCallId
  if (typeof toolCallId !== "string") return { state, patches: [] }

  // ─── מיזוג dev → שרשרת ה-HTTP ───
  // dev תיקן זאת ב-cb1021a ("מניעת כפילויות מפתחות ב-Virtualizer"). ספק ששולח
  // `tool_call` פעמיים עם אותו toolCallId — במקום tool_call_update — היה יוצר
  // בועה שנייה, ואיתה **מפתח כפול** ב-Virtualizer. השרשרת החליפה את המימוש
  // ב-FE ולכן התיקון לא עבר. כאן הוא יושב ב-core ⇒ חל על שני המסלולים.
  const existingIdx = state.messages.findIndex(
    (m) => m.role === "tool" && m.toolCall.toolCallId === toolCallId,
  )
  if (existingIdx !== -1) return handleToolCallUpdate(state, update)

  const name =
    typeof update.kind === "string"
      ? update.kind
      : typeof update.title === "string"
        ? update.title
        : "tool"

  const toolCall: SessionToolCall = {
    toolCallId,
    name,
    kind: typeof update.kind === "string" ? update.kind : undefined,
    args: update.rawInput ?? {},
    status:
      update.status === "pending" ||
      update.status === "in_progress" ||
      update.status === "completed" ||
      update.status === "failed"
        ? update.status
        : "pending",
    title: typeof update.title === "string" ? update.title : undefined,
    result: update.rawOutput,
    content: Array.isArray(update.content) && update.content !== null ? update.content : undefined,
    locations:
      Array.isArray(update.locations) && update.locations !== null ? update.locations : undefined,
  }

  const msgId = nextMsgId(state.nextMessageSeq)
  const meta = metaOf(update)
  const msg: SessionMessage = {
    id: msgId,
    role: "tool",
    messageId: null,
    toolCall,
    ...(meta !== undefined ? { meta } : {}),
  }

  const newVersion = state.version + 1
  const patch: Patch = { version: newVersion, op: "add-message", message: msg }

  return {
    state: {
      ...state,
      version: newVersion,
      messages: [...state.messages, msg],
      nextMessageSeq: state.nextMessageSeq + 1,
      turnState: "calling-tool", // C1: tool_call → 'calling-tool'
    },
    patches: [patch],
  }
}

function handleToolCallUpdate(
  state: SessionState,
  update: Record<string, unknown>,
): { state: SessionState; patches: Patch[] } {
  const toolCallId = update.toolCallId
  if (typeof toolCallId !== "string") return { state, patches: [] }

  const idx = state.messages.findIndex(
    (m) => m.role === "tool" && m.toolCall.toolCallId === toolCallId,
  )
  // ─── slice acp-v2-reduce: שינוי-סמנטיקה מכוון ───
  // 🔴 כאן היה `return { state, patches: [] }` — כלומר עדכון לכלי שטרם נוצר
  // **נזרק בשקט**, וכלי שהספק דיווח עליו פשוט לא הופיע.
  //
  // ב-ACP v2 אין `tool_call` כלל: ה-`tool_call_update` הראשון הוא שיוצר.
  // ⇒ הענף הזה אינו רק "עמידות" אלא **הסמנטיקה הנכונה של הפרוטוקול**.
  // וגם ב-v1 הוא נכון יותר: ספק ששולח update לפני create הוא מקרה-קצה
  // מוכר, וזריקה שקטה היא אותה מחלקת-כשל של ה-gate שהעלים תמונה.
  //
  // ⚠️ אין כאן רקורסיה אינסופית: `handleToolCall` מנתב חזרה לכאן רק כשהוא
  // **מצא** את הכלי, וכאן מנתבים אליו רק כשלא נמצא. כל מסלול צועד פעם אחת.
  if (idx === -1) return handleToolCall(state, update)

  const old = state.messages[idx] as SessionMessage & { role: "tool" }

  // Build partial toolCall (only provided fields)
  const partial: Partial<SessionToolCall> = {}
  if (update.status !== undefined) {
    if (
      update.status === "pending" ||
      update.status === "in_progress" ||
      update.status === "completed" ||
      update.status === "failed"
    ) {
      partial.status = update.status
    }
  }
  if (update.rawInput !== undefined) partial.args = update.rawInput
  if (update.rawOutput !== undefined) partial.result = update.rawOutput
  if (typeof update.kind === "string") partial.kind = update.kind
  if (typeof update.title === "string") partial.title = update.title
  if (update.content !== undefined) {
    partial.content =
      update.content === null
        ? undefined
        : Array.isArray(update.content)
          ? update.content
          : undefined
  }
  if (update.locations !== undefined) {
    partial.locations =
      update.locations === null
        ? undefined
        : Array.isArray(update.locations)
          ? update.locations
          : undefined
  }

  const newToolCall: SessionToolCall = { ...old.toolCall, ...partial }
  const updatedMsg: SessionMessage = { ...old, toolCall: newToolCall }

  const messages = [...state.messages]
  messages[idx] = updatedMsg

  const newVersion = state.version + 1
  const meta = metaOf(update)
  const patch: Patch = {
    version: newVersion,
    op: "update-tool",
    targetId: old.id,
    toolCall: partial,
    ...(meta !== undefined ? { meta } : {}),
  }

  return {
    state: { ...state, version: newVersion, messages },
    patches: [patch],
  }
}

// ─── ACP v2 handlers ─────────────────────────────────────────────────────────
//
// ⚠️ הכל כאן **תוספתי**. ה-CLI-ים בשטח מדברים v1 וימשיכו לדבר v1; מה שמפעיל
// את הענפים האלה הוא **החוט הפנימי שלנו** אחרי צעד 3, שבו ה-BE פולט
// `session/update` בצורת-v2 אל ה-FE.

/**
 * ה-`messageId` **לאחסון** — לא זה ששימש להתאמה.
 *
 * הפולט שלנו נאלץ להמציא מזהה כש-`messageId` היה `null` (‏v2 דורש אחד), ומחזיר
 * את המקורי ב-`_meta`. בלי הקריאה הזו הצד המקבל היה שומר את המזהה המומצא,
 * וה-round-trip היה יוצא **שקול אך לא שווה** — הבדל שמתגלה בדיוק כשמישהו
 * משווה מצבים בין הצדדים.
 */
function storedMessageId(u: Record<string, unknown>, matched: string | null): string | null {
  const meta =
    typeof u._meta === "object" && u._meta !== null
      ? (u._meta as Record<string, unknown>)
      : undefined
  if (meta !== undefined && "_drive/messageId" in meta) {
    const v = meta["_drive/messageId"]
    return typeof v === "string" ? v : null
  }
  return matched
}

/**
 * מפריד את `_drive/timestamp` מ-`_meta` של פריים הודעה שלמה.
 *
 * 🔴 **המפתח נמחק מה-`meta` המאוחסן, ובכוונה.** ‏`metaOf(u)` מחזיר את כל
 * ה-`_meta`, וההודעה שומרת אותו ב-`msg.meta`. בלי המחיקה, ההודעה המשוחזרת
 * מ-snapshot נושאת `meta: { "_drive/timestamp": … }` שלא היה במקור — כלומר
 * ה-round-trip מאדים בצדק. המפתח הוא **חוט**, לא מטא-של-הודעה.
 *
 * ‏`_drive/messageId` דווקא **נשאר** ב-meta — זו התנהגות קיימת, ושינויה
 * מחוץ ל-scope.
 *
 * ─── slice carried-snapshot C0 ───
 */
/**
 * שולף `_meta.codex.startedAt` מצ'אנק הודעת סוכן. המפתח הוא חוט, לא meta שמור:
 * מחרוזת ש-`Date.parse` מבין נמחקת מה-meta וחוזרת כחותמת. כל צורה אחרת נשארת.
 */
function takeCodexStartedAt(meta: Record<string, unknown> | undefined): {
  timestamp: string | undefined
  meta: Record<string, unknown> | undefined
} {
  if (meta === undefined) return { timestamp: undefined, meta }
  const codex = meta.codex
  if (typeof codex !== "object" || codex === null || Array.isArray(codex)) {
    return { timestamp: undefined, meta }
  }
  const clock = (codex as Record<string, unknown>).startedAt
  if (typeof clock !== "string" || Number.isNaN(Date.parse(clock))) {
    return { timestamp: undefined, meta }
  }
  const { startedAt: _dropped, ...restCodex } = codex as Record<string, unknown>
  const rest: Record<string, unknown> = { ...meta }
  if (Object.keys(restCodex).length > 0) rest.codex = restCodex
  else delete rest.codex
  return {
    timestamp: clock,
    meta: Object.keys(rest).length > 0 ? rest : undefined,
  }
}

function splitTimestampMeta(u: Record<string, unknown>): {
  timestamp: string | undefined
  meta: Record<string, unknown> | undefined
} {
  const meta = metaOf(u)
  if (meta === undefined || !("_drive/timestamp" in meta)) return { timestamp: undefined, meta }
  const ts = meta["_drive/timestamp"]
  const { "_drive/timestamp": _dropped, ...rest } = meta
  return {
    timestamp: typeof ts === "string" ? ts : undefined,
    // אם לא נותר כלום — לא מאחסנים `meta` כלל (ולא אובייקט ריק).
    meta: Object.keys(rest).length > 0 ? rest : undefined,
  }
}

/** ContentBlock[] → {טקסט מצטבר, קבצים מצורפים}. אפס-זריקה: מה שאינו טקסט נשמר. */
function splitContentBlocks(blocks: unknown): {
  text: string
  attachments: { mimeType: string; dataBase64: string }[]
} {
  const attachments: { mimeType: string; dataBase64: string }[] = []
  let text = ""
  if (!Array.isArray(blocks)) return { text, attachments }
  for (const raw of blocks) {
    if (typeof raw !== "object" || raw === null) continue
    const b = raw as Record<string, unknown>
    if (b.type === "text" && typeof b.text === "string") {
      text += b.text
    } else if (b.type === "image" && typeof b.mimeType === "string" && typeof b.data === "string") {
      attachments.push({ mimeType: b.mimeType, dataBase64: b.data })
    }
  }
  return { text, attachments }
}

/**
 * upsert של הודעה שלמה — `agent_message` / `user_message` / `agent_thought`.
 *
 * זו היכולת ש-v1 חסר, ובלעדיה snapshot מכווץ אינו ניתן לביטוי בפרוטוקול.
 * ההתאמה היא לפי `messageId` של ACP; ה-Patch שיוצא כבר מדבר ב-id הסינתטי.
 */
function handleWholeMessage(
  state: SessionState,
  role: "user" | "thought" | "assistant",
  u: Record<string, unknown>,
): { state: SessionState; patches: Patch[] } {
  const messageId = typeof u.messageId === "string" ? u.messageId : null
  if (messageId === null) return { state, patches: [] }

  const { text, attachments } = splitContentBlocks(u.content)
  // ⚠️ **הודעה ריקה היא עדיין הודעה, ואינה no-op.**
  //
  // גרסה קודמת של השורה הזו דחתה `content: []` כדי לא לייצר בועה ריקה — וזה
  // היה שגוי: `AgentMessage.content` הוא אופציונלי ב-v2, ומשמעותו "הודעה
  // בזהות הזו קיימת, וכרגע ריקה". הדחייה גרמה להודעה **להיעלם ב-snapshot**
  // (נתפס בטסט ה-round-trip), כלומר בדיוק הזריקה השקטה שהסלייס הזה קיים כדי
  // לסגור.
  //
  // חשש-הבועה-הריקה נשאר מטופל היכן שהוא באמת נוצר — במסלול ה-**chunks**
  // (`handleTextChunk`, שם `!text` עדיין חוסם), ובדרישה ל-`messageId` מתחת.
  // ‏chunk של רווחים אינו הודעה; `agent_message` הוא כן.

  const idx = state.messages.findIndex((m) => m.role === role && m.messageId === messageId)
  const newVersion = state.version + 1
  const turnState: TurnStateValue =
    role === "thought" ? "thinking" : role === "assistant" ? "responding" : state.turnState

  // segment יחיד: ההודעה השלמה **היא** הכיווץ. פיצול-מחדש ל-chunks היה
  // ממציא גבולות שהספק מעולם לא שלח.
  const { timestamp, meta } = splitTimestampMeta(u)
  const segments: SessionSegment[] = text ? [{ id: nextSegId(state.nextSegmentSeq), text }] : []
  const nextSegmentSeq = state.nextSegmentSeq + (text ? 1 : 0)
  const storedMid = storedMessageId(u, messageId)

  // 🔴 גם המפה משוחזרת, ולא רק השדה על ההודעה. ‏`meaningful()` (הטסט שמחזיק
  // את ה-round-trip) מפילה רק `version` ו-`next*Seq`; ‏`messageTimestamps`
  // **כן** בהשוואה, ולכן בלי השורה הזו השחזור אינו שווה למקור. אין פריים
  // חדש ואין שדה-חוט נוסף — המפה נגזרת מההודעות עצמן.
  //
  // המפתח הוא ה-messageId ה**מאוחסן**, כי זה מה ש-`withPendingTs` מחפש בו.
  const messageTimestamps =
    timestamp !== undefined && storedMid !== null
      ? { ...(state.messageTimestamps ?? {}), [storedMid]: timestamp }
      : state.messageTimestamps

  if (idx === -1) {
    const msg: SessionMessage = withPendingTs(
      {
        id: nextMsgId(state.nextMessageSeq),
        role,
        messageId: storedMid,
        segments,
        ...(timestamp !== undefined ? { timestamp } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(meta !== undefined ? { meta } : {}),
      },
      state,
    )
    return {
      state: {
        ...state,
        version: newVersion,
        messages: [...state.messages, msg],
        nextMessageSeq: state.nextMessageSeq + 1,
        nextSegmentSeq,
        turnState,
        ...(messageTimestamps !== state.messageTimestamps ? { messageTimestamps } : {}),
      },
      patches: [{ version: newVersion, op: "add-message", message: msg }],
    }
  }

  const old = state.messages[idx] as SessionMessage & { role: "user" | "thought" | "assistant" }
  const msg: SessionMessage = withPendingTs(
    {
      ...old,
      segments,
      ...(timestamp !== undefined ? { timestamp } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(meta !== undefined ? { meta: { ...(old.meta ?? {}), ...meta } } : {}),
    },
    state,
  )
  const messages = [...state.messages]
  messages[idx] = msg
  return {
    state: {
      ...state,
      version: newVersion,
      messages,
      nextSegmentSeq,
      turnState,
      ...(messageTimestamps !== state.messageTimestamps ? { messageTimestamps } : {}),
    },
    patches: [{ version: newVersion, op: "set-message", targetId: old.id, message: msg }],
  }
}

/** מצבי-הריצה של v2 שהם "עדיין עובד" — ה-turnState שלנו עדין יותר מהם. */
const RUNNING_SUBSTATES: ReadonlySet<TurnStateValue> = new Set<TurnStateValue>([
  "waiting",
  "thinking",
  "responding",
  "calling-tool",
])

/**
 * `state_update` — מצב-התור, שב-v1 **אינו נתון שעובר בחוט כלל**.
 *
 * ⚠️ המיפוי אינו סימטרי, וזה מכוון: v2 מכיר שלושה מצבים, ואנחנו חמישה.
 * `running` הוא **רצפה ולא השמה** — אחרת `running` שמגיע באמצע תשובה היה
 * מחזיר את ה-UI מ"עונה" ל"ממתין".
 */
function handleStateUpdate(
  state: SessionState,
  u: Record<string, unknown>,
): { state: SessionState; patches: Patch[] } {
  const meta = metaOf(u)
  const s = u.state
  const rawMeta = typeof u._meta === "object" && u._meta !== null ? u._meta : {}
  const fine = (rawMeta as Record<string, unknown>)["_drive/turnState"]

  // ⚠️ הרזולוציה העדינה גוברת כשהיא שם. הפולט שלנו (`to-session-update.ts`)
  // מטביע אותה ב-`_meta` דווקא מפני ש-`state_update` מכיר שלוש דרגות ואנחנו
  // חמש; כשהיא קיימת היא סמכותית, ואין צורך בהיגיון-הרצפה שמתחת.
  if (typeof fine === "string" && RUNNING_SUBSTATES.has(fine as TurnStateValue)) {
    if (state.turnState === fine) return { state, patches: [] }
    const newVersion = state.version + 1
    const turnState = fine as TurnStateValue
    return {
      state: { ...state, version: newVersion, turnState },
      patches: [
        {
          version: newVersion,
          op: "update-session",
          changes: { turnState },
          ...(meta !== undefined ? { meta } : {}),
        },
      ],
    }
  }

  if (s === "running" || s === "requires_action") {
    if (RUNNING_SUBSTATES.has(state.turnState)) return { state, patches: [] }
    const newVersion = state.version + 1
    return {
      state: { ...state, version: newVersion, turnState: "waiting" },
      patches: [
        {
          version: newVersion,
          op: "update-session",
          changes: { turnState: "waiting" },
          ...(meta !== undefined ? { meta } : {}),
        },
      ],
    }
  }

  if (s === "idle") {
    // stopReason רגיל = סיום תקין. כל שאר הערכים הם כשל שצריך להיראות —
    // ⇒ allowlist, לא denylist: ערך חדש שלא נכיר ייחשב כשל ולא ייבלע.
    const stopReason = typeof u.stopReason === "string" ? u.stopReason : undefined
    const clean =
      stopReason === undefined || stopReason === "end_turn" || stopReason === "cancelled"
    // ⚠️ **החותמת מגיעה מה-frame, לא מכאן.** הקובץ הזה מוצהר טהור בכותרתו
    // ("אפס Date.now()"), ולכן `reduce` אינו רשאי להמציא זמן — הקליפה היא
    // שמחזיקה שעון (`session-host.ts:691` מטביע `Date.now()` ב-applyTurnEnd).
    // ‏ACP שומר את `_meta` בדיוק לזה: *"attach additional metadata"*.
    // ‏0 = הפולט לא הטביע. ‏`.at` אינו מרונדר בשום מקום ב-FE (רק `.message`),
    // ולכן אפס-זריקה גובר: עדיף הודעה בלי זמן מאשר לבלוע את השגיאה.
    const meta = (typeof u._meta === "object" && u._meta !== null ? u._meta : {}) as Record<
      string,
      unknown
    >
    const at = typeof meta["_drive/at"] === "number" ? (meta["_drive/at"] as number) : 0
    const lastTurnError = clean ? null : { message: stopReason as string, at }
    const newVersion = state.version + 1
    return {
      state: { ...state, version: newVersion, turnState: "idle", lastTurnError },
      patches: [
        {
          version: newVersion,
          op: "update-session",
          changes: { turnState: "idle", lastTurnError },
          ...(meta !== undefined ? { meta } : {}),
        },
      ],
    }
  }

  // v2 שומר ערכי-state לא-מוכרים לווריאנטים עתידיים ⇒ לשאת, לא לזרוק.
  return opaquePatch(state, u)
}

/** `tool_call_content_chunk` — פריט-תוכן אחד מתווסף לכלי קיים. */
function handleToolContentChunk(
  state: SessionState,
  u: Record<string, unknown>,
): { state: SessionState; patches: Patch[] } {
  const toolCallId = u.toolCallId
  if (typeof toolCallId !== "string") return opaquePatch(state, u)
  const idx = state.messages.findIndex(
    (m) => m.role === "tool" && m.toolCall.toolCallId === toolCallId,
  )
  // כלי שאיננו — לשאת, לא לבלוע. הצרכן יחליט.
  if (idx === -1) return opaquePatch(state, u)

  const old = state.messages[idx] as SessionMessage & { role: "tool" }
  const content = [...(old.toolCall.content ?? []), u.content]
  const newVersion = state.version + 1
  const meta = metaOf(u)
  const messages = [...state.messages]
  messages[idx] = { ...old, toolCall: { ...old.toolCall, content } }
  return {
    state: { ...state, version: newVersion, messages },
    patches: [
      {
        version: newVersion,
        op: "update-tool",
        targetId: old.id,
        toolCall: { content },
        ...(meta !== undefined ? { meta } : {}),
      },
    ],
  }
}

/**
 * נושא update לא-מוכר כמות שהוא. מרוכז כאן כי ארבעה מסלולים צריכים אותו.
 *
 * ‏slice carried-snapshot C1: ה-update גם **נרשם ב-state** דרך
 * `recordCarried`, כדי ש-`stateToSessionUpdates` יוכל לפלוט אותו חזרה.
 * ‏`recordCarried` מסנן בעצמו לפי `RECOGNIZED` — כאן מגיעים גם סוגים
 * **מוכרים** שלא ייצרו patches (העטיפה `carry-when-nothing-mapped`).
 */
function opaquePatch(state: SessionState, u: unknown): { state: SessionState; patches: Patch[] } {
  const newVersion = state.version + 1
  return {
    state: recordCarried({ ...state, version: newVersion }, u),
    patches: [{ version: newVersion, op: "opaque", update: u }],
  }
}

// ─── main reduce ───

/**
 * reduceRecognized — dispatch body; may return zero patches for recognized updates.
 */
function reduceRecognized(
  state: SessionState,
  ev: unknown,
): { state: SessionState; patches: Patch[] } {
  if (typeof ev !== "object" || ev === null) return { state, patches: [] }
  const u = ev as Record<string, unknown>
  const sessionUpdate = u.sessionUpdate

  if (typeof sessionUpdate !== "string") return { state, patches: [] }

  // text chunks
  if (
    sessionUpdate === "agent_message_chunk" ||
    sessionUpdate === "agent_thought_chunk" ||
    sessionUpdate === "user_message_chunk"
  ) {
    const content = u.content as Record<string, unknown> | undefined
    if (content?.type !== "text") return { state, patches: [] }
    const text = typeof content.text === "string" ? content.text : ""
    const messageId = storedMessageId(u as Record<string, unknown>, toStringOrNull(u.messageId))
    const role: "user" | "thought" | "assistant" =
      sessionUpdate === "user_message_chunk"
        ? "user"
        : sessionUpdate === "agent_thought_chunk"
          ? "thought"
          : "assistant"
    const rawMeta = metaOf(u)
    const taken = sessionUpdate === "agent_message_chunk" ? takeCodexStartedAt(rawMeta) : undefined
    const meta = taken === undefined ? rawMeta : taken.meta
    const stamped =
      taken?.timestamp !== undefined && messageId !== null
        ? {
            ...state,
            messageTimestamps: {
              ...(state.messageTimestamps ?? {}),
              [messageId]: taken.timestamp,
            },
          }
        : state
    return handleTextChunk(stamped, role, text, messageId, meta)
  }

  // ─── ACP v2: upsert של הודעה שלמה ───
  if (
    sessionUpdate === "agent_message" ||
    sessionUpdate === "agent_thought" ||
    sessionUpdate === "user_message"
  ) {
    const role =
      sessionUpdate === "user_message"
        ? "user"
        : sessionUpdate === "agent_thought"
          ? "thought"
          : "assistant"
    return handleWholeMessage(state, role, u)
  }

  // ─── ACP v2: מצב-התור ───
  if (sessionUpdate === "state_update") {
    return handleStateUpdate(state, u)
  }

  // ─── ההרחבות שלנו: מה שאין לו בית ב-ACP ───
  //
  // ⚠️ שתי אלה נושאות את הפער בין "מצב סשן" אצלנו לבין מה ש-ACP מכיר.
  // הן מסומנות `_drive/` לפי הקונבנציה של הפרוטוקול עצמו להרחבה
  // תלוית-מימוש, כדי שקורא-החוט יראה מיד שהן אינן קנוניות.
  if (sessionUpdate === "_drive/session_update") {
    // status · pending · capabilities · quota. הבולט שבהם הוא `pending`:
    // ב-ACP הרשאה היא **בקשה**, לא שדה — אצלנו היא הפכה למצב מפני
    // שבקשה-ותשובה אינה חוצה SSE. בלי הפריים הזה, דיאלוג-ההרשאה פשוט
    // לא היה חוזר אחרי reconnect.
    const changes = u.changes
    if (typeof changes !== "object" || changes === null) return { state, patches: [] }
    const c = changes as Partial<SessionState>
    const newVersion = state.version + 1
    return {
      state: { ...state, ...c, version: newVersion },
      patches: [{ version: newVersion, op: "update-session", changes: c }],
    }
  }

  if (sessionUpdate === "_drive/reset") {
    // ל-ACP אין מקבילה: שם החלפת-סשן היא חיבור חדש. אצלנו הזרם שורד את
    // ההחלפה ולכן היא חייבת לנסוע בו. אין מטען — שני מוקדי-הפליטה ב-
    // `session-host.ts` (796, 847) פולטים `messages: []` תמיד, כלומר
    // reset הוא **ניקוי** ולא החלפה, ומה שאחריו בונה מחדש.
    const newVersion = state.version + 1
    return {
      state: {
        ...state,
        version: newVersion,
        messages: [],
        nextMessageSeq: 0,
        nextSegmentSeq: 0,
        // ‏reset מאפס `messages`, ולכן כל `after` הופך לעוגן תלוי-באוויר.
        carried: [],
      },
      patches: [
        { version: newVersion, op: "reset", messages: [], nextMessageSeq: 0, nextSegmentSeq: 0 },
      ],
    }
  }

  // tool
  if (sessionUpdate === "tool_call") {
    return handleToolCall(state, u)
  }
  if (sessionUpdate === "tool_call_update") {
    return handleToolCallUpdate(state, u)
  }

  // ─── ACP v2: פריט-תוכן לכלי ───
  if (sessionUpdate === "tool_call_content_chunk") {
    return handleToolContentChunk(state, u)
  }

  // ─── C1: metadata handlers ───

  // session_info_update → update title
  if (sessionUpdate === "session_info_update") {
    const title = u.title
    const meta = metaOf(u)
    if (title === undefined) return { state, patches: [] } // keep-on-undefined
    const newTitle = title === null ? "" : typeof title === "string" ? title : state.title
    if (newTitle === state.title && title !== null) return { state, patches: [] }
    const newVersion = state.version + 1
    const newState: SessionState = { ...state, version: newVersion, title: newTitle }
    const patch: Patch = {
      version: newVersion,
      op: "update-session",
      changes: { title: newTitle },
      ...(meta !== undefined ? { meta } : {}),
    }
    return { state: newState, patches: [patch] }
  }

  // available_commands_update → update commands
  if (sessionUpdate === "available_commands_update") {
    const cmds = Array.isArray(u.availableCommands) ? u.availableCommands : []
    const meta = metaOf(u)
    const newVersion = state.version + 1
    const newState: SessionState = { ...state, version: newVersion, commands: cmds }
    const patch: Patch = {
      version: newVersion,
      op: "update-session",
      changes: { commands: cmds },
      ...(meta !== undefined ? { meta } : {}),
    }
    return { state: newState, patches: [patch] }
  }

  // current_mode_update → update modes.currentModeId (preserve availableModes)
  if (sessionUpdate === "current_mode_update") {
    const modeId = u.currentModeId
    if (typeof modeId !== "string") return { state, patches: [] }
    const meta = metaOf(u)
    const newModes: NonNullable<SessionModes> = {
      availableModes: state.modes?.availableModes ?? [],
      currentModeId: modeId,
    }
    const newVersion = state.version + 1
    const newState: SessionState = { ...state, version: newVersion, modes: newModes }
    const patch: Patch = {
      version: newVersion,
      op: "update-session",
      changes: { modes: newModes },
      ...(meta !== undefined ? { meta } : {}),
    }
    return { state: newState, patches: [patch] }
  }

  // config_option_update → update configOptions
  if (sessionUpdate === "config_option_update") {
    const opts = Array.isArray(u.configOptions) ? u.configOptions : []
    const meta = metaOf(u)
    const newVersion = state.version + 1
    const newState: SessionState = { ...state, version: newVersion, configOptions: opts }
    const patch: Patch = {
      version: newVersion,
      op: "update-session",
      changes: { configOptions: opts },
      ...(meta !== undefined ? { meta } : {}),
    }
    return { state: newState, patches: [patch] }
  }

  // usage_update → update contextUsage (anti-flicker: preserve previous cost)
  if (sessionUpdate === "usage_update") {
    const uu = u as { used?: unknown; size?: unknown; cost?: unknown }
    if (typeof uu.used !== "number" || typeof uu.size !== "number") return { state, patches: [] }
    const meta = metaOf(u)
    const newUsage: SessionUsage = {
      used: uu.used,
      size: uu.size,
      cost: normalizeCost(uu.cost, state.contextUsage?.cost),
    }
    const newVersion = state.version + 1
    const newState: SessionState = { ...state, version: newVersion, contextUsage: newUsage }
    const patch: Patch = {
      version: newVersion,
      op: "update-session",
      changes: { contextUsage: newUsage },
      ...(meta !== undefined ? { meta } : {}),
    }
    return { state: newState, patches: [patch] }
  }

  // _drive/ext_notification: הודעות ה-SDK הגולמיות (_claude/sdkMessage). הן
  // נישאות opaque ל-FE (פרסור subagent transcripts) — חובה לשמר. בנוסף, כש-SDK
  // ‏≥0.3.211 מטביע `timestamp` נייטיב על assistant, מקורלטים אותו להודעה
  // שכבר רודדה, לפי messageId (= id של הודעת ה-API), ורושמים על
  // SessionMessage.timestamp (נחשף ב-session_state). שעון-מקור, לתצוגה בלבד.
  if (sessionUpdate === "_drive/ext_notification") {
    const carried = opaquePatch(state, u) // שימור ה-passthrough ל-FE (subagents)
    if (u.method !== "_claude/sdkMessage") return carried
    const params = u.params as Record<string, unknown> | undefined
    const sdkMsg = params?.message as Record<string, unknown> | undefined
    if (!sdkMsg || sdkMsg.type !== "assistant" || typeof sdkMsg.timestamp !== "string")
      return carried
    const apiMsg = sdkMsg.message as Record<string, unknown> | undefined
    const mid = apiMsg && typeof apiMsg.id === "string" ? apiMsg.id : null
    if (mid === null) return carried
    const ts = sdkMsg.timestamp
    // רושמים ל-buffer לפי messageId — הודעות שייווצרו אחר-כך (assistant טקסט
    // שמגיע אחרי אירוע ה-sdkMessage) יקבלו את הזמן ב-withPendingTs. בנוסף מחילים
    // מיד על כל בועה קיימת שאינה tool עם ה-messageId (thought/assistant).
    let st: SessionState = {
      ...carried.state,
      messageTimestamps: { ...(carried.state.messageTimestamps ?? {}), [mid]: ts },
    }
    const patches: Patch[] = [...carried.patches]
    for (let i = 0; i < st.messages.length; i++) {
      const m = st.messages[i]
      if (m === undefined || m.role === "tool" || m.messageId !== mid || m.timestamp === ts)
        continue
      const msg: SessionMessage = { ...m, timestamp: ts }
      const newVersion = st.version + 1
      const messages = [...st.messages]
      messages[i] = msg
      st = { ...st, version: newVersion, messages }
      patches.push({ version: newVersion, op: "set-message", targetId: m.id, message: msg })
    }
    return { state: st, patches }
  }

  // 🔴 כאן היה `return { state, patches: [] }` — כלומר **כל מה שלא זוהה נזרק
  // בשקט**, ובכללו `plan`/`plan_update`/`plan_removed`. הם מטופלים ב-VM
  // (`reducePlan`), אבל רק בנתיב ה-updates הגולמיים = WS. ב-HTTP ה-FE מקבל
  // Patches ⇒ רשימת-המשימות של הסוכן **לא הייתה קיימת שם כלל**.
  //
  // עכשיו: מה שלא זוהה נישא הלאה כ-`opaque`, בסדר הנכון, בלי שהליבה תבין
  // אותו. הצרכן שכן מבין — מטפל. מי שלא — מתעלם.
  return opaquePatch(state, u)
}

/**
 * reduce — טהור. מקבל update גולמי (הצורה של notification.update), מחזיר state חדש + patches.
 * carry-when-nothing-mapped: recognized update with `_meta` but zero patches → opaque.
 * A clock buffered onto `messageTimestamps` still rides that state. Dropping
 * back to the input state there would forget a whitespace chunk's startedAt.
 */
export function reduce(
  state: SessionState,
  ev: unknown,
): { state: SessionState; patches: Patch[] } {
  if (typeof ev !== "object" || ev === null) return { state, patches: [] }
  const u = ev as Record<string, unknown>
  const result = reduceRecognized(state, ev)
  if (result.patches.length === 0 && metaOf(u) !== undefined) {
    const base = result.state.messageTimestamps !== state.messageTimestamps ? result.state : state
    return opaquePatch(base, u)
  }
  return result
}

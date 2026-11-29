/**
 * reduce.ts — טהור. מקבל update גולמי (notification.update), מחזיר state חדש + patches.
 *
 * אסור לזרוק — update לא-תקין → {state, []} (no-op).
 * אפס IO, אפס browser globals, אפס Date.now() / crypto — ids מ-next*Seq.
 * דפוס: reducePlan (plan.ts) — הקשחה, לא חריגה.
 *
 * ─── slice session-state-reducer C1 (TDD) ───
 */
import { applyPatch } from "./apply-patch"
import {
  type CanonicalToolKind,
  isCanonicalToolKind,
  resolveCanonicalKind,
  type ToolCatalogRules,
  type ToolKindInput,
} from "./canonical-tool"
import { recordCarried } from "./carried"
import { lookupWireSeqIndex, syncWireSeqIndex, wireSeqSlotTaken } from "./message-seq-index"
import { CANONICAL_KIND_META_KEY, SEQ_META_KEY } from "./to-session-update"
import {
  applyToolOutputDelta,
  deriveToolOutputDelta,
  parseToolOutputDelta,
  TOOL_OUTPUT_META_KEY,
  type ToolOutputDelta,
  type ToolOutputRules,
} from "./tool-output"

export type ReduceOptions = {
  readonly toolOutput?: ToolOutputRules
  readonly toolCatalog?: ToolCatalogRules
  readonly resolveCanonicalKind?: (input: ToolKindInput) => CanonicalToolKind
}

import type {
  MessageContentChunk,
  MessageContentPlaceholder,
  Patch,
  SessionMessage,
  SessionModes,
  SessionSegment,
  SessionState,
  SessionToolCall,
  SessionUsage,
  TurnStateValue,
} from "./types"
import { AVAILABLE_MODES_META, isCleanStopReason } from "./types"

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

function rawMeta(u: Record<string, unknown>): Record<string, unknown> | undefined {
  const m = u._meta
  if (typeof m === "object" && m !== null && Object.keys(m).length > 0) {
    return m as Record<string, unknown>
  }
  return undefined
}

/** Atomic extraction of provider `_meta` — `_drive/seq` and `_drive/canonicalKind` are wire-only and stripped. */
function metaOf(u: Record<string, unknown>): Record<string, unknown> | undefined {
  const m = rawMeta(u)
  if (m === undefined) return undefined
  if (!Object.hasOwn(m, SEQ_META_KEY) && !Object.hasOwn(m, CANONICAL_KIND_META_KEY)) return m
  const { [SEQ_META_KEY]: _seq, [CANONICAL_KIND_META_KEY]: _ck, ...rest } = m
  return Object.keys(rest).length > 0 ? rest : undefined
}

function canonicalKindMetaOf(u: Record<string, unknown>): CanonicalToolKind | undefined {
  const ck = rawMeta(u)?.[CANONICAL_KIND_META_KEY]
  return isCanonicalToolKind(ck) ? ck : undefined
}

export function wireSeqOf(u: Record<string, unknown>): number | undefined {
  const seq = rawMeta(u)?.[SEQ_META_KEY]
  return typeof seq === "number" && Number.isInteger(seq) && seq >= 0 ? seq : undefined
}

function allocMessageId(
  state: SessionState,
  wireSeq?: number,
): { id: string; nextMessageSeq: number } {
  if (wireSeq !== undefined) {
    const id = `m_${wireSeq}`
    if (!wireSeqSlotTaken(state, wireSeq)) {
      return { id, nextMessageSeq: Math.max(state.nextMessageSeq, wireSeq + 1) }
    }
  }
  return { id: nextMsgId(state.nextMessageSeq), nextMessageSeq: state.nextMessageSeq + 1 }
}

function readToolUpdate(
  update: Record<string, unknown>,
  rules: ToolOutputRules | undefined,
  previous?: SessionToolCall,
): {
  meta?: Record<string, unknown>
  outputFields?: Pick<SessionToolCall, "output" | "outputRank">
  delta?: ToolOutputDelta
} {
  const rawMeta = metaOf(update)
  const canonical = rawMeta !== undefined && Object.hasOwn(rawMeta, TOOL_OUTPUT_META_KEY)
  let meta = rawMeta
  if (rawMeta && (canonical || rules)) {
    const entries = Object.entries(rawMeta)
    const kept = entries.filter(
      ([key]) => key !== TOOL_OUTPUT_META_KEY && rules?.metaKeys[key] !== "append",
    )
    if (kept.length !== entries.length) meta = kept.length ? Object.fromEntries(kept) : undefined
  }
  if (canonical) {
    const delta = parseToolOutputDelta(rawMeta?.[TOOL_OUTPUT_META_KEY])
    if (!delta) return { meta }
    return { meta, delta, outputFields: { output: applyToolOutputDelta(previous?.output, delta) } }
  }
  if (!rules) return { meta }
  const { delta, output, rank } = deriveToolOutputDelta(
    { output: previous?.output, rank: previous?.outputRank },
    {
      hasRawOutput: Object.hasOwn(update, "rawOutput"),
      rawOutput: update.rawOutput,
      meta: rawMeta,
    },
    rules,
  )
  return delta ? { meta, delta, outputFields: { output, outputRank: rank } } : { meta }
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

/**
 * A voice-conversation message (`_meta["_drive/voice"]`, set by a provider whose agent has its own
 * realtime voice) is the user talking with that voice — not a turn of the agent. It must not move
 * the turn state, or the session looks busy after every spoken reply (and after replaying them).
 */
function isVoiceMessage(meta: Record<string, unknown> | undefined): boolean {
  return meta?.["_drive/voice"] !== undefined
}

function chunkTargetIndex(
  state: SessionState,
  role: "user" | "thought" | "assistant",
  messageId: string | null,
  wireSeq?: number,
): number {
  if (wireSeq !== undefined) {
    const bySeq = lookupWireSeqIndex(state, wireSeq, role)
    if (bySeq !== -1) return bySeq
  }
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
  return targetIdx
}

function handleTextChunk(
  state: SessionState,
  role: "user" | "thought" | "assistant",
  text: string,
  messageId: string | null,
  meta?: Record<string, unknown>,
  wireSeq?: number,
): { state: SessionState; patches: Patch[] } {
  if (!text) return { state, patches: [] }

  const targetIdx = chunkTargetIndex(state, role, messageId, wireSeq)
  const last = state.messages[targetIdx]
  const newVersion = state.version + 1
  const seqMatched =
    wireSeq !== undefined && last !== undefined && last.id === `m_${wireSeq}` && last.role === role

  // C1: derive turnState from content role (user_message_chunk = replay, no change)
  const newTurnState = isVoiceMessage(meta)
    ? state.turnState
    : role === "thought"
      ? "thinking"
      : role === "assistant"
        ? "responding"
        : state.turnState

  if (canGroupWith(last, role, messageId) || seqMatched) {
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
      state: syncWireSeqIndex(
        state,
        {
          ...state,
          version: newVersion,
          messages,
          nextSegmentSeq: state.nextSegmentSeq + 1,
          turnState: newTurnState,
        },
        patch,
      ),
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
    const { id: msgId } = allocMessageId(state, wireSeq)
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
    const next = applyPatch(state, patch)
    return {
      state: isVoiceMessage(meta)
        ? { ...next, turnState: state.turnState }
        : { ...next, turnState: newTurnState },
      patches: [patch],
    }
  }
}

function computeCanonicalKind(
  update: Record<string, unknown>,
  input: ToolKindInput,
  options: ReduceOptions | undefined,
): CanonicalToolKind | undefined {
  const fromMeta = canonicalKindMetaOf(update)
  if (fromMeta !== undefined) return fromMeta
  if (options?.resolveCanonicalKind) return options.resolveCanonicalKind(input)
  if (options?.toolCatalog) return resolveCanonicalKind(input, options.toolCatalog)
  return undefined
}

function handleToolCall(
  state: SessionState,
  update: Record<string, unknown>,
  options: ReduceOptions | undefined,
  wireSeq?: number,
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
  if (existingIdx !== -1) return handleToolCallUpdate(state, update, options, wireSeq)

  const kind = typeof update.kind === "string" ? update.kind : undefined
  const title = typeof update.title === "string" ? update.title : undefined
  const name = kind ?? title ?? "tool"
  const canonicalKind = computeCanonicalKind(
    update,
    {
      toolCallId,
      name,
      ...(kind !== undefined ? { kind } : {}),
      ...(title !== undefined ? { title } : {}),
    },
    options,
  )

  const { meta, outputFields } = readToolUpdate(update, options?.toolOutput)
  const status =
    update.status === "pending" ||
    update.status === "in_progress" ||
    update.status === "completed" ||
    update.status === "failed"
      ? update.status
      : "pending"
  const toolCall: SessionToolCall = {
    toolCallId,
    name,
    ...(canonicalKind !== undefined ? { canonicalKind } : {}),
    args: update.rawInput ?? {},
    status,
    ...(kind !== undefined ? { kind } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(update.rawOutput !== undefined ? { result: update.rawOutput } : {}),
    ...(Array.isArray(update.content) && update.content !== null
      ? { content: update.content }
      : {}),
    ...(Array.isArray(update.locations) && update.locations !== null
      ? { locations: update.locations }
      : {}),
    ...outputFields,
  }

  const { id: msgId } = allocMessageId(state, wireSeq)
  const msg: SessionMessage = {
    id: msgId,
    role: "tool",
    messageId: null,
    toolCall,
    ...(meta !== undefined ? { meta } : {}),
  }

  const newVersion = state.version + 1
  const patch: Patch = { version: newVersion, op: "add-message", message: msg }
  const next = applyPatch(state, patch)
  return {
    state: { ...next, turnState: "calling-tool" },
    patches: [patch],
  }
}

function handleToolCallUpdate(
  state: SessionState,
  update: Record<string, unknown>,
  options: ReduceOptions | undefined,
  wireSeq?: number,
): { state: SessionState; patches: Patch[] } {
  const toolCallId = update.toolCallId
  if (typeof toolCallId !== "string") return { state, patches: [] }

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
  const idx = state.messages.findIndex(
    (m) => m.role === "tool" && m.toolCall.toolCallId === toolCallId,
  )
  if (idx === -1) return handleToolCall(state, update, options, wireSeq)

  const old = state.messages[idx] as SessionMessage & { role: "tool" }

  // Build partial toolCall (only provided fields)
  const { meta, outputFields, delta } = readToolUpdate(update, options?.toolOutput, old.toolCall)
  const partial: Partial<SessionToolCall> = { ...outputFields }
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
  if (update.rawInput !== undefined && update.rawInput !== null) partial.args = update.rawInput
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
  const nextKind = partial.kind ?? old.toolCall.kind
  const nextTitle = partial.title ?? old.toolCall.title
  const fromMeta = canonicalKindMetaOf(update)
  if (fromMeta !== undefined) {
    if (fromMeta !== old.toolCall.canonicalKind) partial.canonicalKind = fromMeta
  } else if (
    (old.toolCall.canonicalKind === undefined || old.toolCall.canonicalKind === "generic") &&
    (partial.kind !== undefined || partial.title !== undefined)
  ) {
    const resolved = computeCanonicalKind(
      update,
      {
        toolCallId,
        name: old.toolCall.name,
        ...(nextKind !== undefined ? { kind: nextKind } : {}),
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
      },
      options,
    )
    if (resolved !== undefined && resolved !== old.toolCall.canonicalKind) {
      partial.canonicalKind = resolved
    }
  }

  const newToolCall: SessionToolCall = { ...old.toolCall, ...partial }
  const updatedMsg: SessionMessage = { ...old, toolCall: newToolCall }

  const messages = [...state.messages]
  messages[idx] = updatedMsg

  const newVersion = state.version + 1
  const patch: Patch = {
    version: newVersion,
    op: "update-tool",
    targetId: old.id,
    toolCall: partial,
    ...(delta !== undefined ? { outputDelta: delta } : {}),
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

type MessageContent = Pick<
  Extract<SessionMessage, { segments: SessionSegment[] }>,
  "attachments" | "contentPlaceholders"
>

function nonTextContent(
  role: "user" | "thought" | "assistant",
  block: Record<string, unknown>,
): MessageContentChunk | undefined {
  const kind = block.type
  if (kind !== "image" && kind !== "audio" && kind !== "resource_link" && kind !== "resource") {
    return undefined
  }
  const mimeType = typeof block.mimeType === "string" ? block.mimeType : undefined
  if (role === "user" && kind === "image") {
    if (mimeType === undefined || typeof block.data !== "string") return undefined
    return { mimeType, dataBase64: block.data }
  }
  const placeholder: MessageContentPlaceholder = { kind }
  if (kind === "resource_link") {
    if (typeof block.uri === "string") placeholder.uri = block.uri
    placeholder.label = typeof block.name === "string" ? block.name : (placeholder.uri ?? "")
  }
  if (mimeType !== undefined) placeholder.mimeType = mimeType
  return placeholder
}

function handleContentChunk(
  state: SessionState,
  role: "user" | "thought" | "assistant",
  messageId: string | null,
  contentChunk: MessageContentChunk,
  meta?: Record<string, unknown>,
  wireSeq?: number,
): { state: SessionState; patches: Patch[] } {
  const targetIdx = chunkTargetIndex(state, role, messageId, wireSeq)
  const last = state.messages[targetIdx]
  const version = state.version + 1
  const seqMatched =
    wireSeq !== undefined && last !== undefined && last.id === `m_${wireSeq}` && last.role === role
  const grouped = canGroupWith(last, role, messageId) || seqMatched ? last : undefined
  const freshId = grouped ? undefined : allocMessageId(state, wireSeq)
  const message = withPendingTs(
    {
      ...(grouped ?? {
        id: freshId?.id ?? nextMsgId(state.nextMessageSeq),
        role,
        messageId,
        segments: [],
        ...(meta ? { meta } : {}),
      }),
      ...("dataBase64" in contentChunk
        ? { attachments: [...(grouped?.attachments ?? []), contentChunk] }
        : { contentPlaceholders: [...(grouped?.contentPlaceholders ?? []), contentChunk] }),
    },
    state,
  )
  const patch: Patch = grouped
    ? { version, op: "set-message", targetId: grouped.id, message, contentChunk }
    : { version, op: "add-message", message, contentChunk }
  const next = applyPatch(state, patch)
  const nextMessageSeq =
    grouped || freshId === undefined ? next.nextMessageSeq : freshId.nextMessageSeq
  return {
    state: isVoiceMessage(meta)
      ? { ...next, turnState: state.turnState, nextMessageSeq }
      : { ...next, nextMessageSeq },
    patches: [patch],
  }
}

function splitContentBlocks(
  role: "user" | "thought" | "assistant",
  blocks: unknown,
): { text: string; content: MessageContent } {
  const attachments: NonNullable<MessageContent["attachments"]> = []
  const contentPlaceholders: MessageContentPlaceholder[] = []
  let text = ""
  if (Array.isArray(blocks)) {
    for (const raw of blocks) {
      if (typeof raw !== "object" || raw === null) continue
      const block = raw as Record<string, unknown>
      if (block.type === "text" && typeof block.text === "string") {
        text += block.text
      } else if (
        block.type === "image" &&
        typeof block.mimeType === "string" &&
        typeof block.data === "string"
      ) {
        attachments.push({ mimeType: block.mimeType, dataBase64: block.data })
      } else {
        const content = nonTextContent(role, block)
        if (content && !("dataBase64" in content)) contentPlaceholders.push(content)
      }
    }
  }
  return {
    text,
    content: {
      ...(attachments.length ? { attachments } : {}),
      ...(contentPlaceholders.length ? { contentPlaceholders } : {}),
    },
  }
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

  const { text, content } = splitContentBlocks(role, u.content)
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

  const wireSeq = wireSeqOf(u)
  let idx = state.messages.findIndex((m) => m.role === role && m.messageId === messageId)
  if (idx === -1 && wireSeq !== undefined) {
    idx = lookupWireSeqIndex(state, wireSeq, role)
  }
  const newVersion = state.version + 1
  const turnState: TurnStateValue = isVoiceMessage(metaOf(u))
    ? state.turnState
    : role === "thought"
      ? "thinking"
      : role === "assistant"
        ? "responding"
        : state.turnState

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
    const { id } = allocMessageId(state, wireSeq)
    const msg: SessionMessage = withPendingTs(
      {
        id,
        role,
        messageId: storedMid,
        segments,
        ...(timestamp !== undefined ? { timestamp } : {}),
        ...content,
        ...(meta !== undefined ? { meta } : {}),
      },
      state,
    )
    const addPatch: Patch = { version: newVersion, op: "add-message", message: msg }
    const added = applyPatch(state, addPatch)
    const withTs = {
      ...added,
      nextSegmentSeq,
      turnState,
      ...(messageTimestamps !== state.messageTimestamps ? { messageTimestamps } : {}),
    }
    return { state: withTs, patches: [addPatch] }
  }

  const old = state.messages[idx] as SessionMessage & { role: "user" | "thought" | "assistant" }
  const { contentPlaceholders: _previousPlaceholders, ...previous } = old
  const msg: SessionMessage = withPendingTs(
    {
      ...previous,
      segments,
      ...(timestamp !== undefined ? { timestamp } : {}),
      ...content,
      ...(meta !== undefined ? { meta: { ...(old.meta ?? {}), ...meta } } : {}),
    },
    state,
  )
  const messages = [...state.messages]
  messages[idx] = msg
  const setPatch: Patch = { version: newVersion, op: "set-message", targetId: old.id, message: msg }
  return {
    state: syncWireSeqIndex(
      state,
      {
        ...state,
        version: newVersion,
        messages,
        nextSegmentSeq,
        turnState,
        ...(messageTimestamps !== state.messageTimestamps ? { messageTimestamps } : {}),
      },
      setPatch,
    ),
    patches: [setPatch],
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
  const fine = meta?.["_drive/turnState"]
  const clearedReason = state.stopReason != null ? { stopReason: null } : {}

  // ⚠️ הרזולוציה העדינה גוברת כשהיא שם. הפולט שלנו (`to-session-update.ts`)
  // מטביע אותה ב-`_meta` דווקא מפני ש-`state_update` מכיר שלוש דרגות ואנחנו
  // חמש; כשהיא קיימת היא סמכותית, ואין צורך בהיגיון-הרצפה שמתחת.
  if (typeof fine === "string" && RUNNING_SUBSTATES.has(fine as TurnStateValue)) {
    if (state.turnState === fine && state.stopReason == null) return { state, patches: [] }
    const newVersion = state.version + 1
    const turnState = fine as TurnStateValue
    return {
      state: { ...state, version: newVersion, turnState, ...clearedReason },
      patches: [
        {
          version: newVersion,
          op: "update-session",
          changes: { turnState, ...clearedReason },
          ...(meta !== undefined ? { meta } : {}),
        },
      ],
    }
  }

  if (s === "running" || s === "requires_action") {
    if (RUNNING_SUBSTATES.has(state.turnState)) return { state, patches: [] }
    const newVersion = state.version + 1
    return {
      state: { ...state, version: newVersion, turnState: "waiting", ...clearedReason },
      patches: [
        {
          version: newVersion,
          op: "update-session",
          changes: { turnState: "waiting", ...clearedReason },
          ...(meta !== undefined ? { meta } : {}),
        },
      ],
    }
  }

  if (s === "idle") {
    // stopReason רגיל = סיום תקין. כל שאר הערכים הם כשל שצריך להיראות —
    // ⇒ allowlist, לא denylist: ערך חדש שלא נכיר ייחשב כשל ולא ייבלע.
    const stopReason = typeof u.stopReason === "string" ? u.stopReason : undefined
    // ⚠️ **החותמת מגיעה מה-frame, לא מכאן.** הקובץ הזה מוצהר טהור בכותרתו
    // ("אפס Date.now()"), ולכן `reduce` אינו רשאי להמציא זמן — הקליפה היא
    // שמחזיקה שעון (מחזור חיי התור ב-host מטביע `Date.now()`).
    // ‏ACP שומר את `_meta` בדיוק לזה: *"attach additional metadata"*.
    // ‏0 = הפולט לא הטביע. ‏`.at` אינו מרונדר בשום מקום ב-FE (רק `.message`),
    // ולכן אפס-זריקה גובר: עדיף הודעה בלי זמן מאשר לבלוע את השגיאה.
    const at = meta?.["_drive/at"]
    const lastTurnError =
      stopReason !== undefined && (typeof at === "number" || !isCleanStopReason(stopReason))
        ? { message: stopReason, at: typeof at === "number" ? at : 0 }
        : null
    const newVersion = state.version + 1
    const changes = {
      turnState: "idle" as const,
      lastTurnError,
      ...(stopReason === "cancelled" && lastTurnError === null ? { stopReason } : clearedReason),
    }
    return {
      state: { ...state, version: newVersion, ...changes },
      patches: [
        {
          version: newVersion,
          op: "update-session",
          changes,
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
  options?: ReduceOptions,
): { state: SessionState; patches: Patch[] } {
  if (typeof ev !== "object" || ev === null) return { state, patches: [] }
  const u = ev as Record<string, unknown>
  const sessionUpdate = u.sessionUpdate

  if (typeof sessionUpdate !== "string") return { state, patches: [] }

  // Message chunks
  if (
    sessionUpdate === "agent_message_chunk" ||
    sessionUpdate === "agent_thought_chunk" ||
    sessionUpdate === "user_message_chunk"
  ) {
    const content = u.content as Record<string, unknown> | undefined
    const messageId = storedMessageId(u as Record<string, unknown>, toStringOrNull(u.messageId))
    const wireSeq = wireSeqOf(u)
    const role: "user" | "thought" | "assistant" =
      sessionUpdate === "user_message_chunk"
        ? "user"
        : sessionUpdate === "agent_thought_chunk"
          ? "thought"
          : "assistant"
    if (content?.type === "text") {
      const text = typeof content.text === "string" ? content.text : ""
      return handleTextChunk(state, role, text, messageId, metaOf(u), wireSeq)
    }
    const parsed = content && nonTextContent(role, content)
    return parsed
      ? handleContentChunk(state, role, messageId, parsed, metaOf(u), wireSeq)
      : { state, patches: [] }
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
    // ACP switches sessions on a new connection. Our stream stays open, so
    // this update clears the old transcript before any replay in the batch.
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
    return handleToolCall(state, u, options, wireSeqOf(u))
  }
  if (sessionUpdate === "tool_call_update") {
    return handleToolCallUpdate(state, u, options, wireSeqOf(u))
  }

  // ─── ACP v2: פריט-תוכן לכלי ───
  if (sessionUpdate === "tool_call_content_chunk") {
    return handleToolContentChunk(state, u)
  }

  // ─── C1: metadata handlers ───

  // session_info_update → update title; `_meta["_drive/turnState"]: "idle"` also ends the turn.
  //
  // ⚠️ The turn-end mark rides a standard ACP update on purpose. A provider whose agent works
  // between prompts (a voice hand-off runs as a turn no prompt owns, so no prompt response ends
  // it) needs a way to say "idle". A `state_update` line is not ACP v1: the SDK on the backend
  // rejects it ("Invalid params") before it reaches this reducer — measured 18/11/2026, a Codex
  // session stayed "responding" forever. `_meta` on `session_info_update` passes the SDK.
  if (sessionUpdate === "session_info_update") {
    const title = u.title
    const meta = metaOf(u)
    const endsTurn = meta?.["_drive/turnState"] === "idle" && state.turnState !== "idle"
    const newTitle =
      title === undefined // keep-on-undefined
        ? state.title
        : title === null
          ? ""
          : typeof title === "string"
            ? title
            : state.title
    const titleChanges = title !== undefined && !(newTitle === state.title && title !== null)
    if (!titleChanges && !endsTurn) return { state, patches: [] }
    const newVersion = state.version + 1
    const newState: SessionState = {
      ...state,
      version: newVersion,
      title: newTitle,
      ...(endsTurn ? { turnState: "idle" as const } : {}),
    }
    const patch: Patch = {
      version: newVersion,
      op: "update-session",
      changes: {
        ...(titleChanges ? { title: newTitle } : {}),
        ...(endsTurn ? { turnState: "idle" as const } : {}),
      },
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
    const availableModes = meta?.[AVAILABLE_MODES_META]
    const newModes: NonNullable<SessionModes> = {
      availableModes: Array.isArray(availableModes)
        ? availableModes
        : (state.modes?.availableModes ?? []),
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
    const opts = u.configOptions
    if (!Array.isArray(opts)) return { state, patches: [] }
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
 */
export function reduce(
  state: SessionState,
  ev: unknown,
  options?: ReduceOptions,
): { state: SessionState; patches: Patch[] } {
  if (typeof ev !== "object" || ev === null) return { state, patches: [] }
  const u = ev as Record<string, unknown>
  const result = reduceRecognized(state, ev, options)
  if (
    result.patches.length === 0 &&
    u.sessionUpdate !== "config_option_update" &&
    metaOf(u) !== undefined
  ) {
    return opaquePatch(state, u)
  }
  return result
}

/**
 * apply-patch-mutable.ts — מיישם Patch על Bubble[] של FE (מוטציה ממוקדת).
 *
 * שומר ריאקטיביות Svelte ($state):
 * - append-segment: segments.push() — עובד כי segments[] הוא deep $state proxy.
 * - update-tool: object-replacement (חדש — כמו #handleToolCallUpdate, §8.3).
 * - reset: splice(0) + push(...) — ניקוי ואכלוס.
 *
 * mappers מוזרקים (לא import), מאפשרים stub דטרמיניסטי ב-property test (C3).
 *
 * ─── slice session-state-reducer C3 ───
 */
import type { Patch, SessionMessage } from "@drive-coding/core/session"
import type { Bubble, BubbleVoice, ToolBubble, ToolContent, ToolLocation } from "$lib/types/bubble"

// ─── Mapper types (injected) ───

export type PatchMappers = {
  mapToolContent: (raw: unknown[]) => ToolContent[]
  mapLocations: (raw: unknown[]) => ToolLocation[]
}

// ─── SessionMessage → Bubble mapping ───

/** The voice-conversation mark (`_meta["_drive/voice"]`), validated; undefined for ordinary messages. */
export function voiceOfMeta(meta: Record<string, unknown> | undefined): BubbleVoice | undefined {
  const v = meta?.["_drive/voice"] as
    | { kind?: unknown; role?: unknown; transcript?: unknown }
    | undefined
  if (v?.kind === "speech" && (v.role === "user" || v.role === "assistant")) {
    return { kind: "speech", role: v.role }
  }
  if (v?.kind === "handoff") {
    return typeof v.transcript === "string" && v.transcript.trim()
      ? { kind: "handoff", transcript: v.transcript }
      : { kind: "handoff" }
  }
  return undefined
}

export function sessionMsgToBubble(msg: SessionMessage, mappers: PatchMappers): Bubble {
  if (msg.role === "tool") {
    return {
      id: msg.id,
      kind: "tool",
      messageId: null,
      createdAt: 0, // FE-only field — 0 for core-derived bubbles (not visible in replay)
      toolCall: {
        toolCallId: msg.toolCall.toolCallId,
        name: msg.toolCall.name,
        kind: msg.toolCall.kind,
        ...(msg.toolCall.canonicalKind !== undefined && {
          canonicalKind: msg.toolCall.canonicalKind,
        }),
        args: msg.toolCall.args,
        status: msg.toolCall.status,
        title: msg.toolCall.title,
        result: msg.toolCall.result,
        ...(msg.toolCall.output !== undefined && { output: msg.toolCall.output }),
        content:
          msg.toolCall.content != null ? mappers.mapToolContent(msg.toolCall.content) : undefined,
        locations:
          msg.toolCall.locations != null ? mappers.mapLocations(msg.toolCall.locations) : undefined,
      },
      segments: [],
    } satisfies ToolBubble
  }
  // user / thought / assistant
  const kind = msg.role === "assistant" ? "message" : msg.role === "thought" ? "thought" : "user"
  // createdAt מוזן מ-timestamp הנייטיב (SDK ≥0.3.211, מקורלט ב-reduce). בלעדיו
  // נשאר 0 — מה שגרם לתווית להציג epoch (02:00 בשעון ישראל) בנתיב ה-patches.
  const parsedTs = msg.timestamp != null ? Date.parse(msg.timestamp) : Number.NaN
  const createdAt = Number.isNaN(parsedTs) ? 0 : parsedTs
  const voice = voiceOfMeta(msg.meta)
  return {
    id: msg.id,
    kind,
    messageId: msg.messageId,
    createdAt,
    segments: msg.segments,
    ...(voice !== undefined && { voice }),
    ...(msg.contentPlaceholders !== undefined && { contentPlaceholders: msg.contentPlaceholders }),
    ...(kind === "user" &&
      "attachments" in msg &&
      msg.attachments != null && { attachments: msg.attachments }),
  } as Bubble
}

// ─── applyPatchMutable ───

/**
 * applyPatchMutable — מיישם רצף patches על Bubble[] ב-מוטציה ממוקדת.
 *
 * @param bubbles  מערך ה-Bubble[] של ה-VM ($state proxy ב-Svelte)
 * @param patches  רשימת patches מ-reduce
 * @param mappers  mapToolContent + mapLocations (מוזרקים, לא import)
 */
export function applyPatchMutable(
  bubbles: Bubble[],
  patches: Patch[],
  mappers: PatchMappers,
): void {
  for (const patch of patches) {
    switch (patch.op) {
      case "add-message": {
        bubbles.push(sessionMsgToBubble(patch.message, mappers))
        break
      }

      // ─── slice acp-v2-reduce ───
      // ⚠️ **object-replacement, לא מוטציה של השדות.** בועה שמוחלפת בשלמותה
      // חייבת להיות אובייקט חדש, אחרת ה-`{#key}`/הזיהוי ב-Virtualizer עלול
      // להחזיק את הישן. זהו בדיוק הדפוס של update-tool מתחת.
      case "set-message": {
        const idx = bubbles.findIndex((b) => b.id === patch.targetId)
        if (idx === -1) break
        bubbles[idx] = sessionMsgToBubble(patch.message, mappers)
        break
      }

      case "append-segment": {
        const b = bubbles.find((b) => b.id === patch.targetId)
        if (!b || b.kind === "tool") break
        // segments.push() — עובד עם Svelte $state deep proxy
        b.segments.push(patch.segment)
        break
      }

      case "update-tool": {
        const idx = bubbles.findIndex((b) => b.id === patch.targetId)
        if (idx === -1) break
        const old = bubbles[idx]!
        if (old.kind !== "tool") break

        // immutable object-replacement (כמו #handleToolCallUpdate, שומר reactivity)
        const newToolCall = {
          ...old.toolCall,
          ...(patch.toolCall.status !== undefined && { status: patch.toolCall.status }),
          ...(patch.toolCall.args !== undefined && { args: patch.toolCall.args }),
          ...(patch.toolCall.result !== undefined && { result: patch.toolCall.result }),
          ...(patch.toolCall.output !== undefined && { output: patch.toolCall.output }),
          ...(patch.toolCall.kind !== undefined && { kind: patch.toolCall.kind }),
          ...(patch.toolCall.canonicalKind !== undefined && {
            canonicalKind: patch.toolCall.canonicalKind,
          }),
          ...(patch.toolCall.title !== undefined && { title: patch.toolCall.title }),
          ...(patch.toolCall.content !== undefined && {
            content:
              patch.toolCall.content === null
                ? undefined
                : Array.isArray(patch.toolCall.content)
                  ? mappers.mapToolContent(patch.toolCall.content)
                  : undefined,
          }),
          ...(patch.toolCall.locations !== undefined && {
            locations:
              patch.toolCall.locations === null
                ? undefined
                : Array.isArray(patch.toolCall.locations)
                  ? mappers.mapLocations(patch.toolCall.locations)
                  : undefined,
          }),
        }
        bubbles[idx] = { ...old, toolCall: newToolCall }
        break
      }

      case "reset": {
        // מחיקה + אכלוס (מוטציה על אותו מערך — $state proxy נשמר)
        bubbles.splice(
          0,
          bubbles.length,
          ...patch.messages.map((m) => sessionMsgToBubble(m, mappers)),
        )
        break
      }
    }
  }
}

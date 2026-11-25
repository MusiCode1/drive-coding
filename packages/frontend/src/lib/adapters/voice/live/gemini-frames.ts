import type { LiveEvent } from "@drive-coding/core/voice/live-types"
import { base64ToBytes } from "../base64.js"

type GeminiPart = {
  inlineData?: { data?: string }
}

export type GeminiMessage = {
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean }
  goAway?: { timeLeft?: unknown }
  setupComplete?: { sessionId?: string }
  toolCall?: { functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[] }
  serverContent?: {
    inputTranscription?: { text?: string }
    outputTranscription?: { text?: string }
    modelTurn?: { parts?: GeminiPart[] }
    interrupted?: boolean
    turnComplete?: boolean
    generationComplete?: boolean
  }
  usageMetadata?: { totalTokenCount?: number; promptTokenCount?: number }
}

/** Maps one Gemini Live frame to zero or more LiveEvents. Exported for unit tests. */
export function normalizeGeminiFrame(msg: GeminiMessage): LiveEvent[] {
  const events: LiveEvent[] = []

  if (msg.setupComplete !== undefined) {
    events.push({ type: "session_started" })
  }

  const inputText = msg.serverContent?.inputTranscription?.text
  if (inputText) {
    events.push({ type: "transcript", role: "user", text: inputText, final: false })
  }

  const outputText = msg.serverContent?.outputTranscription?.text
  if (outputText) {
    events.push({ type: "transcript", role: "assistant", text: outputText, final: false })
  }

  for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
    const b64 = part.inlineData?.data
    if (b64) events.push({ type: "audio", pcm: base64ToBytes(b64) })
  }

  for (const call of msg.toolCall?.functionCalls ?? []) {
    if (!call.id || !call.name) continue
    events.push({
      type: "action",
      id: call.id,
      name: call.name,
      args: call.args ?? {},
    })
  }

  if (msg.serverContent?.interrupted) {
    events.push({ type: "interrupted" })
  }

  if (msg.serverContent?.turnComplete) {
    events.push({ type: "turn_done", role: "assistant" })
  }

  const usage = msg.usageMetadata
  if (usage?.totalTokenCount !== undefined) {
    events.push({
      type: "usage",
      totalTokens: usage.totalTokenCount,
      promptTokens: usage.promptTokenCount ?? 0,
    })
  }

  if (msg.sessionResumptionUpdate) {
    const { newHandle, resumable } = msg.sessionResumptionUpdate
    events.push({ type: "resumption", handle: newHandle || null, resumable: resumable === true })
  }

  if (msg.goAway) {
    events.push({ type: "go_away", timeLeftMs: durationMs(msg.goAway.timeLeft) })
  }

  return events
}

function durationMs(duration: unknown): number | null {
  if (typeof duration === "string" && /^\d+(?:\.\d+)?s$/.test(duration)) {
    const ms = Number(duration.slice(0, -1)) * 1_000
    return Number.isFinite(ms) ? ms : null
  }
  if (
    typeof duration !== "object" ||
    !duration ||
    !("seconds" in duration || "nanos" in duration)
  ) {
    return null
  }
  const { seconds = 0, nanos = 0 } = duration as { seconds?: unknown; nanos?: unknown }
  const secondsValue =
    typeof seconds === "string" && /^\d+$/.test(seconds) ? Number(seconds) : seconds
  if (
    typeof secondsValue !== "number" ||
    !Number.isSafeInteger(secondsValue) ||
    secondsValue < 0 ||
    typeof nanos !== "number" ||
    !Number.isInteger(nanos) ||
    nanos < 0 ||
    nanos >= 1_000_000_000
  ) {
    return null
  }
  return secondsValue * 1_000 + nanos / 1_000_000
}

export function describeGeminiMessage(message: unknown): Record<string, unknown> {
  const rec = message as { text?: unknown; data?: unknown }
  let json = ""
  try {
    json = JSON.stringify(message, (_k, v) =>
      typeof v === "string" && v.length > 80 ? `${v.slice(0, 24)}…(${v.length})` : v,
    )
    if (json.length > 360) json = `${json.slice(0, 360)}…`
  } catch {
    json = "(unserializable)"
  }
  return {
    json,
    text: typeof rec.text === "string" ? rec.text.slice(0, 80) : "",
    dataN: typeof rec.data === "string" ? rec.data.length : 0,
    ctor: Object.getPrototypeOf(message)?.constructor?.name ?? "",
  }
}

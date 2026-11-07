/**
 * זיהוי צריכת סיום-תור על החוט.
 * WS: id ו-result.stopReason במדויק, לא חיפוש טקסט.
 * HTTP: רק data שאחרי סימון הזרם, ובתוך אותו JSON — sessionId או id של התור.
 */

export type TurnScope = {
  requestId: number | string
  sessionId: string
  stopReason: "end_turn" | "cancelled"
  after: number
}

export function sseDataPayloads(text: string): unknown[] {
  const payloads: unknown[] = []
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue
    const raw = line.slice("data:".length).trim()
    if (raw === "") continue
    try {
      payloads.push(JSON.parse(raw))
    } catch {
      // שורת data חלקית אינה התאמה
    }
  }
  return payloads
}

function sameId(left: unknown, right: number | string): boolean {
  return left === right
}

function messageMatches(message: unknown, scope: TurnScope): boolean {
  if (typeof message !== "object" || message === null) return false
  const record = message as {
    id?: unknown
    result?: { stopReason?: unknown }
    params?: { sessionId?: unknown; update?: { stopReason?: unknown } }
  }
  if (sameId(record.id, scope.requestId) && record.result?.stopReason === scope.stopReason) return true
  return record.params?.sessionId === scope.sessionId && record.params.update?.stopReason === scope.stopReason
}

export function payloadMatchesTurn(payload: unknown, scope: TurnScope): boolean {
  const messages = Array.isArray(payload) ? payload : [payload]
  return messages.some((message) => messageMatches(message, scope))
}

export function httpTurnConsumed(stream: string, scope: TurnScope): boolean {
  return sseDataPayloads(stream.slice(scope.after)).some((payload) => payloadMatchesTurn(payload, scope))
}

export function wsTurnConsumed(frames: readonly string[], scope: TurnScope): boolean {
  for (const frame of frames) {
    for (const line of frame.split("\n")) {
      if (line.trim() === "") continue
      let payload: unknown
      try {
        payload = JSON.parse(line)
      } catch {
        continue
      }
      if (payloadMatchesTurn(payload, scope)) return true
    }
  }
  return false
}

/**
 * זיהוי צריכת סיום-תור על החוט.
 * WS: רק response עם id מדויק ו-result.stopReason. notification אינו תשובת prompt.
 * HTTP: רק data שאחרי סימון הזרם; response או notification של אותו תור.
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

function responseMatches(message: unknown, scope: TurnScope): boolean {
  if (typeof message !== "object" || message === null) return false
  const record = message as { id?: unknown; result?: { stopReason?: unknown } }
  return sameId(record.id, scope.requestId) && record.result?.stopReason === scope.stopReason
}

function notificationMatches(message: unknown, scope: TurnScope): boolean {
  if (typeof message !== "object" || message === null) return false
  const record = message as { params?: { sessionId?: unknown; update?: { stopReason?: unknown } } }
  return record.params?.sessionId === scope.sessionId && record.params.update?.stopReason === scope.stopReason
}

export function payloadMatchesTurn(payload: unknown, scope: TurnScope): boolean {
  const messages = Array.isArray(payload) ? payload : [payload]
  return messages.some((message) => responseMatches(message, scope) || notificationMatches(message, scope))
}

function payloadIsPromptResult(payload: unknown, scope: TurnScope): boolean {
  const messages = Array.isArray(payload) ? payload : [payload]
  return messages.some((message) => responseMatches(message, scope))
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
      if (payloadIsPromptResult(payload, scope)) return true
    }
  }
  return false
}

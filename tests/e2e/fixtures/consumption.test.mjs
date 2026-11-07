import assert from "node:assert/strict"
import test from "node:test"

import { httpTurnConsumed, wsTurnConsumed } from "./consumption.ts"

const scope = { requestId: 7, sessionId: "conv-1", stopReason: "cancelled", after: 0 }

test("WS מתאים id ו-stopReason במדויק ולא טקסט שמכיל את המספר", () => {
  const other = JSON.stringify({ jsonrpc: "2.0", id: 17, result: { stopReason: "cancelled" } })
  const text = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { text: "id 7 cancelled" } })
  assert.equal(wsTurnConsumed([other, text], scope), false)
  const exact = JSON.stringify({ jsonrpc: "2.0", id: 7, result: { stopReason: "cancelled" } })
  assert.equal(wsTurnConsumed([other, exact], scope), true)
  assert.equal(wsTurnConsumed([JSON.stringify({ jsonrpc: "2.0", id: 7, result: { stopReason: "end_turn" } })], scope), false)
})

test("WS מתעלם מ-notification עם אותו sessionId ו-stopReason", () => {
  const notice = JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "conv-1", update: { sessionUpdate: "state_update", stopReason: "cancelled" } },
  })
  assert.equal(wsTurnConsumed([notice], scope), false)
  const sse = `event: update\nid: 11\ndata: ${notice}\n\n`
  assert.equal(httpTurnConsumed(sse, scope), true)
  assert.equal(httpTurnConsumed(sse, { ...scope, after: sse.length }), false)
})

test("HTTP מתעלם מסיום שכבר היה בזרם ומתאים רק את התור הנוכחי", () => {
  const oldTurn = `event: update\nid: 4\ndata: ${JSON.stringify([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "conv-1", update: { sessionUpdate: "state_update", stopReason: "cancelled" } },
    },
  ])}\n\n`
  const otherSession = `event: update\nid: 9\ndata: ${JSON.stringify([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "conv-2", update: { sessionUpdate: "state_update", stopReason: "cancelled" } },
    },
  ])}\n\n`
  const current = `event: update\nid: 11\ndata: ${JSON.stringify([
    {
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "conv-1", update: { sessionUpdate: "state_update", stopReason: "cancelled" } },
    },
  ])}\n\n`
  const stream = oldTurn + otherSession + current
  assert.equal(httpTurnConsumed(stream, { ...scope, after: 0 }), true)
  assert.equal(httpTurnConsumed(oldTurn + otherSession, { ...scope, after: oldTurn.length }), false)
  assert.equal(httpTurnConsumed(stream, { ...scope, after: (oldTurn + otherSession).length }), true)
  assert.equal(httpTurnConsumed(stream, { ...scope, after: stream.length }), false)
  assert.equal(
    httpTurnConsumed(stream, { ...scope, stopReason: "end_turn", after: (oldTurn + otherSession).length }),
    false,
  )
})

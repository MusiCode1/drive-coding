import { randomUUID } from "node:crypto"
import { bubble, clickStop, sendPrompt, stopButton, switchToTyping } from "../fixtures/chat.ts"
import { expect, markStream, test, waitConsumed } from "../fixtures/conversation.ts"
import type { TurnScope } from "../fixtures/consumption.ts"

function nonce(): string {
  return `e2e-${randomUUID()}`
}

function occurrences(text: string, needle: string): number {
  let count = 0
  let from = 0
  while (from <= text.length) {
    const at = text.indexOf(needle, from)
    if (at === -1) return count
    count += 1
    from = at + needle.length
  }
  return count
}

function turnScope(
  requestId: number | string,
  sessionId: string,
  stopReason: TurnScope["stopReason"],
  after: number,
): TurnScope {
  return { requestId, sessionId, stopReason, after }
}

async function releaseThrough(
  control: { release: (turnId: string, stage: "first-chunk" | "second-chunk" | "complete") => Promise<void> },
  turnId: string,
): Promise<void> {
  await control.release(turnId, "first-chunk")
  await control.release(turnId, "second-chunk")
  await control.release(turnId, "complete")
}

test("A שליחה, סטרימינג וסיום", async ({ conversation }) => {
  const { t, ready } = await conversation.connectSession()
  expect(conversation.wires.consoleErrors, conversation.wires.consoleErrors.join("\n")).toEqual([])
  await switchToTyping(conversation.page, t)
  const text = nonce()
  await sendPrompt(conversation.page, t, text)
  const prompt = await conversation.control.waitFor("prompt_received")
  expect(prompt.type).toBe("prompt_received")
  if (prompt.type !== "prompt_received") return
  expect(prompt.text).toBe(text)
  expect(prompt.runId).toBe(ready.runId)
  await expect(bubble(conversation.page, "end", text)).toHaveCount(1)
  const stop = stopButton(conversation.page, t)
  await expect(stop).toHaveCount(1)
  await expect(stop).toBeEnabled()
  const marked = await markStream(conversation.page, conversation.wires)

  await conversation.control.release(prompt.turnId, "first-chunk")
  const first = await conversation.control.waitFor("chunk_sent", prompt.turnId)
  expect(first.type === "chunk_sent" && first.text).toBe("E2E-PREFIX")
  const agent = bubble(conversation.page, "start", "E2E-PREFIX")
  await expect(agent).toHaveCount(1)
  expect(conversation.control.seen("turn_ended", prompt.turnId)).toBe(false)

  await conversation.control.release(prompt.turnId, "second-chunk")
  await conversation.control.waitFor("chunk_sent", prompt.turnId)
  await expect(agent).toHaveCount(1)
  await expect(agent).toContainText("E2E-SUFFIX")
  const body = await agent.innerText()
  expect(occurrences(body, "E2E-PREFIX")).toBe(1)
  expect(occurrences(body, "E2E-SUFFIX")).toBe(1)
  expect(body.indexOf("E2E-PREFIX")).toBeLessThan(body.indexOf("E2E-SUFFIX"))
  await expect(stop).toBeEnabled()

  await conversation.control.release(prompt.turnId, "complete")
  const ended = await conversation.control.waitFor("turn_ended", prompt.turnId)
  expect(ended.type === "turn_ended" && ended.stopReason).toBe("end_turn")
  if (ended.type !== "turn_ended") return
  await waitConsumed(
    conversation.page,
    conversation.wires,
    conversation.transport,
    turnScope(ended.requestId, prompt.sessionId, "end_turn", marked),
    stop,
  )

  const follow = nonce()
  const followMark = await markStream(conversation.page, conversation.wires)
  await sendPrompt(conversation.page, t, follow)
  const second = await conversation.control.waitFor("prompt_received")
  expect(second.type).toBe("prompt_received")
  if (second.type !== "prompt_received" || prompt.type !== "prompt_received") return
  expect(second.sessionId).toBe(prompt.sessionId)
  expect(second.runId).toBe(ready.runId)
  expect(second.text).toBe(follow)
  await releaseThrough(conversation.control, second.turnId)
  const secondEnd = await conversation.control.waitFor("turn_ended", second.turnId)
  expect(secondEnd.type === "turn_ended" && secondEnd.stopReason).toBe("end_turn")
  if (secondEnd.type !== "turn_ended") return
  await waitConsumed(
    conversation.page,
    conversation.wires,
    conversation.transport,
    turnScope(secondEnd.requestId, second.sessionId, "end_turn", followMark),
    stop,
  )
  await expect(bubble(conversation.page, "end", follow)).toHaveCount(1)
  const answers = conversation.page.locator('[data-side="start"]').filter({ hasText: "E2E-PREFIX" })
  await expect(answers).toHaveCount(2)
  expect(await answers.nth(0).innerText()).toBe(body)
  const followBody = await answers.nth(1).innerText()
  expect(occurrences(followBody, "E2E-PREFIX")).toBe(1)
  expect(occurrences(followBody, "E2E-SUFFIX")).toBe(1)
  await conversation.control.assertPromptCount(2)
  expect(conversation.wires.consoleErrors, conversation.wires.consoleErrors.join("\n")).toEqual([])
  await expect(conversation.page.getByRole("alert")).toHaveCount(0)
})

test("B ביטול לפני טקסט והמשך", async ({ conversation }) => {
  const { t, ready } = await conversation.connectSession()
  await switchToTyping(conversation.page, t)
  const text = nonce()
  await sendPrompt(conversation.page, t, text)
  const prompt = await conversation.control.waitFor("prompt_received")
  if (prompt.type !== "prompt_received") throw new Error("prompt_received חסר")
  await expect(bubble(conversation.page, "end", text)).toHaveCount(1)
  const marked = await markStream(conversation.page, conversation.wires)
  await clickStop(conversation.page, t)
  const cancel = await conversation.control.waitFor("cancel_received", prompt.turnId)
  expect(cancel.type === "cancel_received" && cancel.sessionId).toBe(prompt.sessionId)
  expect(cancel.type === "cancel_received" && cancel.text).toBe(text)
  const ended = await conversation.control.waitFor("turn_ended", prompt.turnId)
  expect(ended.type === "turn_ended" && ended.stopReason).toBe("cancelled")
  if (ended.type !== "turn_ended" || cancel.type !== "cancel_received") return
  await expect(bubble(conversation.page, "start", "E2E-PREFIX")).toHaveCount(0)
  await conversation.control.release(prompt.turnId, "first-chunk")
  const suppressed = await conversation.control.waitFor("release_suppressed", prompt.turnId)
  expect(suppressed.type === "release_suppressed" && suppressed.stage).toBe("first-chunk")
  await waitConsumed(
    conversation.page,
    conversation.wires,
    conversation.transport,
    turnScope(ended.requestId, prompt.sessionId, "cancelled", marked),
    stopButton(conversation.page, t),
  )

  const follow = nonce()
  await sendPrompt(conversation.page, t, follow)
  const second = await conversation.control.waitFor("prompt_received")
  if (second.type !== "prompt_received") throw new Error("prompt שני חסר")
  expect(second.sessionId).toBe(prompt.sessionId)
  expect(second.runId).toBe(ready.runId)
  await releaseThrough(conversation.control, second.turnId)
  await conversation.control.waitFor("turn_ended", second.turnId)
  await expect(bubble(conversation.page, "end", text)).toHaveCount(1)
  await expect(bubble(conversation.page, "end", follow)).toHaveCount(1)
  await expect(bubble(conversation.page, "start", "E2E-SUFFIX")).toHaveCount(1)
  await conversation.control.assertPromptCount(2)
  expect(conversation.wires.consoleErrors, conversation.wires.consoleErrors.join("\n")).toEqual([])
})

test("C ביטול באמצע תשובה והמשך", async ({ conversation }) => {
  const { t, ready } = await conversation.connectSession()
  await switchToTyping(conversation.page, t)
  const text = nonce()
  await sendPrompt(conversation.page, t, text)
  const prompt = await conversation.control.waitFor("prompt_received")
  if (prompt.type !== "prompt_received") throw new Error("prompt_received חסר")
  await expect(bubble(conversation.page, "end", text)).toHaveCount(1)
  const marked = await markStream(conversation.page, conversation.wires)
  await conversation.control.release(prompt.turnId, "first-chunk")
  await conversation.control.waitFor("chunk_sent", prompt.turnId)
  const agent = bubble(conversation.page, "start", "E2E-PREFIX")
  await expect(agent).toHaveCount(1)
  await clickStop(conversation.page, t)
  const cancel = await conversation.control.waitFor("cancel_received", prompt.turnId)
  expect(cancel.type === "cancel_received" && cancel.sessionId).toBe(prompt.sessionId)
  expect(cancel.type === "cancel_received" && cancel.text).toBe(text)
  const ended = await conversation.control.waitFor("turn_ended", prompt.turnId)
  expect(ended.type === "turn_ended" && ended.stopReason).toBe("cancelled")
  if (ended.type !== "turn_ended" || cancel.type !== "cancel_received") return
  await expect(agent).toHaveCount(1)
  await expect(bubble(conversation.page, "start", "E2E-SUFFIX")).toHaveCount(0)
  const before = await agent.innerText()
  await conversation.control.release(prompt.turnId, "second-chunk")
  const suppressed = await conversation.control.waitFor("release_suppressed", prompt.turnId)
  expect(suppressed.type === "release_suppressed" && suppressed.stage).toBe("second-chunk")
  expect(await agent.innerText()).toBe(before)
  await waitConsumed(
    conversation.page,
    conversation.wires,
    conversation.transport,
    turnScope(ended.requestId, prompt.sessionId, "cancelled", marked),
    stopButton(conversation.page, t),
  )

  const follow = nonce()
  await sendPrompt(conversation.page, t, follow)
  const second = await conversation.control.waitFor("prompt_received")
  if (second.type !== "prompt_received") throw new Error("prompt שני חסר")
  expect(second.sessionId).toBe(prompt.sessionId)
  expect(second.runId).toBe(ready.runId)
  await releaseThrough(conversation.control, second.turnId)
  await conversation.control.waitFor("turn_ended", second.turnId)
  await expect(bubble(conversation.page, "end", follow)).toHaveCount(1)
  const answers = conversation.page.locator('[data-side="start"]').filter({ hasText: "E2E-PREFIX" })
  await expect(answers).toHaveCount(2)
  expect(await answers.nth(0).innerText()).toBe(before)
  expect((await answers.nth(0).innerText()).includes("E2E-SUFFIX")).toBe(false)
  const followBody = await answers.nth(1).innerText()
  expect(occurrences(followBody, "E2E-SUFFIX")).toBe(1)
  expect(followBody).not.toBe(before)
  await conversation.control.assertPromptCount(2)
  expect(conversation.wires.consoleErrors, conversation.wires.consoleErrors.join("\n")).toEqual([])
})

/**
 * לוקייטורים של השיחה. עוגנים הם מפתחות i18n ו-data-side,
 * לא מחלקות עיצוב ולא .first() שמסתיר כפילות.
 */
import { expect, type Locator, type Page } from "@playwright/test"
import type { MessageKey } from "@drive-coding/core/i18n"
import type { T } from "./connect.ts"

const STOP_KEYS = [
  "playbackControls.stopRun",
  "playbackControls.stopRun.thinking",
  "playbackControls.stopRun.responding",
  "playbackControls.stopRun.callingTool",
] as const satisfies readonly MessageKey[]

function exactPattern(labels: readonly string[]): RegExp {
  const escaped = labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  return new RegExp(`^(?:${escaped.join("|")})$`)
}

export function typingForm(page: Page, t: T): Locator {
  return page.getByPlaceholder(t("record.placeholder")).locator("xpath=ancestor::form[1]")
}

export function stopButton(page: Page, t: T): Locator {
  return typingForm(page, t).getByRole("button", { name: exactPattern(STOP_KEYS.map((key) => t(key))) })
}

export function bubble(page: Page, side: "start" | "end", text: string): Locator {
  return page.locator(`[data-side="${side}"]`).filter({ hasText: text })
}

export async function switchToTyping(page: Page, t: T): Promise<void> {
  const tab = page.getByRole("button", { name: t("record.tab.type"), exact: true })
  await expect(tab).toHaveCount(1)
  await tab.click()
  await expect(page.getByPlaceholder(t("record.placeholder"))).toBeVisible()
}

export async function sendPrompt(page: Page, t: T, text: string): Promise<void> {
  const form = typingForm(page, t)
  await form.getByPlaceholder(t("record.placeholder")).fill(text)
  const send = form.getByRole("button", { name: t("record.send"), exact: true })
  await expect(send).toHaveCount(1)
  await expect(send).toBeEnabled()
  await send.click()
}

export async function clickStop(page: Page, t: T): Promise<void> {
  const stop = stopButton(page, t)
  await expect(stop).toHaveCount(1)
  await expect(stop).toBeEnabled()
  await stop.click()
}

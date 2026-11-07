/**
 * בקרה שלילית לנתיב ה-artifacts: trace נפתח ו-screenshot הוא PNG,
 * גם כשאין retry.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test as base } from "@playwright/test"
import { launchContainerChrome, type ContainerChrome } from "../fixtures/container-chrome.ts"

const test = base.extend<{}, { chrome: ContainerChrome }>({
  chrome: [
    async ({}, use) => {
      let chrome: ContainerChrome | undefined
      try {
        chrome = await launchContainerChrome()
        await use(chrome)
      } finally {
        if (chrome) await chrome.dispose()
      }
    },
    { scope: "worker" },
  ],
})

test("trace ו-screenshot נשמרים בלי retry", async ({ chrome }) => {
  const dir = mkdtempSync(join(tmpdir(), "dc-e2e-art-"))
  const context = await chrome.browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "he-IL",
  })
  try {
    await context.tracing.start({ screenshots: true, snapshots: true })
    const page = await context.newPage()
    await page.setContent("<h1>e2e-artifact</h1>")
    await page.screenshot({ path: join(dir, "failure.png") })
    await context.tracing.stop({ path: join(dir, "trace.zip") })
    const png = readFileSync(join(dir, "failure.png"))
    expect(png[0]).toBe(0x89)
    expect(png[1]).toBe(0x50)
    execFileSync("unzip", ["-t", join(dir, "trace.zip")], { stdio: "pipe" })
  } finally {
    await context.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

import { defineConfig } from "@playwright/test"

const httpMobile = { transport: "http" as const, viewport: { width: 390, height: 844 } }
const httpDesktop = { transport: "http" as const, viewport: { width: 1280, height: 800 } }
const wsMobile = { transport: "ws" as const, viewport: { width: 390, height: 844 } }
const wsDesktop = { transport: "ws" as const, viewport: { width: 1280, height: 800 } }

/**
 * smoke נשאר פרויקט נפרד. ארבעת פרויקטי השיחה רצים עם retries=0
 * ושומרים trace בעצמם, לא דרך on-first-retry.
 */
export default defineConfig({
  testDir: "./specs",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 1,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  projects: [
    {
      name: "smoke",
      testMatch: /\/(skeleton|disconnect|i18n-anchors|model-picker)\.spec\.ts/,
      use: { trace: "on-first-retry", screenshot: "only-on-failure" },
    },
    {
      name: "conversation-http-mobile",
      testMatch: /conversation\.spec\.ts/,
      retries: 0,
      metadata: httpMobile,
      use: { trace: "off", screenshot: "off" },
    },
    {
      name: "conversation-http-desktop",
      testMatch: /conversation\.spec\.ts/,
      retries: 0,
      metadata: httpDesktop,
      use: { trace: "off", screenshot: "off" },
    },
    {
      name: "conversation-ws-mobile",
      testMatch: /conversation\.spec\.ts/,
      retries: 0,
      metadata: wsMobile,
      use: { trace: "off", screenshot: "off" },
    },
    {
      name: "conversation-ws-desktop",
      testMatch: /conversation\.spec\.ts/,
      retries: 0,
      metadata: wsDesktop,
      use: { trace: "off", screenshot: "off" },
    },
    {
      name: "conversation-artifacts",
      testMatch: /conversation-artifacts\.spec\.ts/,
      retries: 0,
      use: { trace: "off", screenshot: "off" },
    },
  ],
})

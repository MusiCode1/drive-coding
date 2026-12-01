import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { expect, it } from "vitest"
import { registerFrontend } from "./frontend.js"

it("serves normal browser assets and enforces frame isolation on Android HTML and its HEAD response", async () => {
  const root = await mkdtemp(join(tmpdir(), "dc-android-html-"))
  try {
    await writeFile(join(root, "index.html"), "<!doctype html><title>App</title>")
    await mkdir(join(root, "_app", "immutable"), { recursive: true })
    await writeFile(join(root, "_app", "immutable", "app.js"), "console.log('app')")
    const app = new Hono()
    app.get("/api/health", (c) => c.json({ ok: true }))
    await registerFrontend(app, root)

    const headers = { "User-Agent": "Mozilla/5.0 DriveCodingAndroid/1" }
    const browser = await app.request("/chat")
    expect(browser.headers.get("Content-Security-Policy")).toBeNull()
    expect(browser.headers.get("Vary")).toContain("User-Agent")

    for (const method of ["GET", "HEAD"]) {
      const android = await app.request("/chat", { method, headers })
      expect(android.status).toBe(200)
      expect(android.headers.get("Content-Security-Policy")).toContain("frame-src 'none'")
      expect(android.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'")
      expect(android.headers.get("Permissions-Policy")).toBe("microphone=(self), camera=()")
      expect(android.headers.get("X-Drive-Coding-Android-Profile")).toBe("1")
      expect(android.headers.get("Cache-Control")).toBe("no-store")
    }

    const asset = await app.request("/_app/immutable/app.js", { headers })
    expect(await asset.text()).toBe("console.log('app')")
    expect(asset.headers.get("Cache-Control")).toContain("immutable")
    expect(asset.headers.get("X-Drive-Coding-Android-Profile")).toBeNull()
    const api = await app.request("/api/health", { headers })
    expect(await api.json()).toEqual({ ok: true })
    expect(api.headers.get("X-Drive-Coding-Android-Profile")).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

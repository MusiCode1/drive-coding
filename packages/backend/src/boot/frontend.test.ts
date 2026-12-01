import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import { Hono } from "hono"
import { expect, it } from "vitest"
import { registerFrontend } from "./frontend.js"

const nativeProductPage = new URL(
  "../../../android/product/src/main/java/io/drivecoding/android/ProductPage.java",
  import.meta.url,
)

it("serves normal browser assets and enforces frame isolation on Android HTML and its HEAD response", async () => {
  const root = await mkdtemp(join(tmpdir(), "dc-android-html-"))
  try {
    const bootstrap = "window.ready = true\r\n"
    const head = `<head data-test="x > y">`
    const originalHtml = `<!doctype html>\n<html lang="en">${head}<title>App</title></head><body><script>${bootstrap}</script></body></html>`
    await writeFile(join(root, "index.html"), originalHtml)
    await writeFile(join(root, "invalid.html"), "<head-test></head-test>")
    const lateHead = "<script>window.ready = true</script><head><title>Late head</title></head>"
    await writeFile(join(root, "late.html"), lateHead)
    const impliedHead = "\u00a0<head><title>Implicit head precedes this tag</title></head>"
    await writeFile(join(root, "implied.html"), impliedHead)
    await mkdir(join(root, "_app", "immutable"), { recursive: true })
    await writeFile(join(root, "_app", "immutable", "app.js"), "console.log('app')")
    const app = new Hono()
    app.use("/chat", async (c, next) => {
      c.header("ETag", '"original-html"')
      await next()
    })
    app.get("/api/health", (c) => c.json({ ok: true }))
    await registerFrontend(app, root)

    const headers = { "User-Agent": "Mozilla/5.0 DriveCodingAndroid/1" }
    const browser = await app.request("/chat")
    expect(browser.headers.get("Content-Security-Policy")).toBeNull()
    expect(browser.headers.get("Vary")).toContain("User-Agent")
    expect(browser.headers.get("Content-Length")).toBe(String(Buffer.byteLength(originalHtml)))
    expect(browser.headers.get("ETag")).toBe('"original-html"')
    expect(await browser.text()).toBe(originalHtml)

    for (const method of ["GET", "HEAD"]) {
      const android = await app.request("/chat", { method, headers })
      expect(android.status).toBe(200)
      expect(android.headers.get("Content-Security-Policy")).toContain("frame-src 'none'")
      expect(android.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'")
      expect(android.headers.get("Content-Security-Policy")).toContain("script-src-attr 'none'")
      expect(android.headers.get("Permissions-Policy")).toBe("microphone=(self), camera=()")
      expect(android.headers.get("Cache-Control")).toBe("no-store")
      expect(android.headers.get("Content-Length")).toBeNull()
      expect(android.headers.get("ETag")).toBeNull()
      const body = await android.text()
      if (method === "GET") {
        const hash = createHash("sha256")
          .update(bootstrap.replaceAll("\r\n", "\n"))
          .digest("base64")
        const [profileMeta, metaPolicy] =
          body.match(
            /<meta http-equiv="Content-Security-Policy" data-drive-coding-android-profile="3" content="([^"]+)">/,
          ) ?? []
        if (!profileMeta || !metaPolicy) throw new Error("Missing Android CSP meta")
        expect(metaPolicy).toContain(`'sha256-${hash}'`)
        expect(metaPolicy).not.toContain("frame-ancestors")
        expect(android.headers.get("Content-Security-Policy")).toBe(
          `${metaPolicy}; frame-ancestors 'none'`,
        )
        expect(body).toBe(originalHtml.replace(head, `${head}${profileMeta}`))

        const javaSource = await readFile(nativeProductPage, "utf8")
        const [, check] = javaSource.match(/CHECK_AUDIO_PROFILE = """\n([\s\S]+?)""";/) ?? []
        if (!check) throw new Error("Missing native Android profile check")
        const href = "https://app.example.test/chat"
        const window = { length: 0 }
        Object.assign(window, { top: window })
        const accepts = (content?: string, currentRevision = true, early = true) => {
          const meta =
            content === undefined
              ? null
              : {
                  matches: (selector: string) =>
                    currentRevision &&
                    selector ===
                      'meta[http-equiv="Content-Security-Policy"][data-drive-coding-android-profile="3"]',
                  getAttribute: () => content,
                }
          const document = {
            head: {
              firstElementChild: early ? meta : { matches: () => false },
              querySelector: () => ({}),
            },
          }
          // Deliberately pass no response headers to the native renderer check.
          return runInNewContext(`(${check})(${JSON.stringify(href)})`, {
            document,
            location: { href },
            window,
          })
        }
        expect(accepts(metaPolicy)).toBe(true)
        expect(accepts(metaPolicy, false)).toBe(false)
        expect(accepts(metaPolicy, true, false)).toBe(false)
        expect(accepts()).toBe(false)
        expect(accepts(metaPolicy.replace("frame-src 'none'", "frame-src 'self'"))).toBe(false)
        expect(
          accepts(metaPolicy.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")),
        ).toBe(false)
        window.length = 1
        expect(accepts(metaPolicy)).toBe(false)
      } else {
        expect(body).toBe("")
      }
      expect(android.headers.get("X-Drive-Coding-Android-Profile")).toBe(
        method === "GET" ? "3" : null,
      )
    }

    const invalid = await app.request("/invalid.html", { headers })
    expect(await invalid.text()).toBe("<head-test></head-test>")
    expect(invalid.headers.get("X-Drive-Coding-Android-Profile")).toBeNull()
    const late = await app.request("/late.html", { headers })
    expect(await late.text()).toBe(lateHead)
    expect(late.headers.get("X-Drive-Coding-Android-Profile")).toBeNull()
    const implied = await app.request("/implied.html", { headers })
    expect(await implied.text()).toBe(impliedHead)
    expect(implied.headers.get("X-Drive-Coding-Android-Profile")).toBeNull()

    const probe = await app.request("/chat", { headers: { "User-Agent": "DriveCodingProbe/1" } })
    expect(await probe.text()).toBe(originalHtml)
    expect(probe.headers.get("Content-Security-Policy")).toBeNull()
    const unsupported = await app.request("/chat", {
      headers: { "User-Agent": "Mozilla/5.0 DriveCodingAndroid/999" },
    })
    expect(await unsupported.text()).toBe(originalHtml)
    expect(unsupported.headers.get("X-Drive-Coding-Android-Profile")).toBeNull()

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

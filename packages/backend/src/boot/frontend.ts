import { createHash } from "node:crypto"
import { createLogger } from "@drive-coding/core/log"
import { serveStatic } from "@hono/node-server/serve-static"
import type { Hono } from "hono"
import { isBinary } from "../binary.js"

const log = createLogger("backend.server")
const ANDROID_DOCUMENT = '<meta name="drive-coding-android-profile" content="1">'

function safeInlineScripts(html: string): string {
  // Hash the generated SPA bootstrap. Local frames inherit this policy, so their own
  // inline scripts and event handlers cannot execute even on browsers allowing srcdoc.
  return Array.from(
    html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi),
    ([, script = ""]) => {
      const hash = createHash("sha256").update(script.replace(/\r\n?/g, "\n")).digest("base64")
      return ` 'sha256-${hash}'`
    },
  ).join("")
}

/** Use the same HTML and transport as the browser, with frame isolation for the native WebView. */
export async function registerFrontend(app: Hono, feStaticDir?: string): Promise<void> {
  if (!feStaticDir && !isBinary()) return

  app.use("/*", async (c, next) => {
    await next()
    const path = c.req.path
    const html = c.res.headers.get("Content-Type")?.startsWith("text/html")
    if (feStaticDir && c.res.ok && !path.startsWith("/api") && !path.startsWith("/proxy")) {
      const cache =
        !html && path.startsWith("/_app/immutable/")
          ? "public, max-age=31536000, immutable"
          : "no-cache"
      c.header("Cache-Control", cache)
    }
    if (!html) return
    c.header("Vary", "User-Agent", { append: true })
    if (!/(?:^|\s)DriveCodingAndroid\/1(?:\s|$)/.test(c.req.header("User-Agent") ?? "")) return
    if (c.res.status !== 200) return
    c.header("Content-Length", undefined)
    c.header("ETag", undefined)
    // Hono may reuse the current body when updating finalized response headers.
    const body = c.req.method === "HEAD" ? "" : await c.res.clone().text()
    if (c.req.method !== "HEAD") {
      const protectedBody = body.replace(/<head\b[^>]*>/i, (head) => `${head}${ANDROID_DOCUMENT}`)
      const { headers, status, statusText } = c.res
      c.res = new Response(protectedBody, { headers, status, statusText })
    }
    c.header("Cache-Control", "no-store")
    c.header(
      "Content-Security-Policy",
      `frame-src 'none'; child-src 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'wasm-unsafe-eval'${safeInlineScripts(body)}; script-src-attr 'none'; worker-src 'self' blob:`,
      { append: true },
    )
    c.header("Permissions-Policy", "microphone=(self), camera=()")
    c.header("X-Drive-Coding-Android-Profile", "1")
  })

  if (!feStaticDir) {
    const { FE } = await import("../fe-manifest.gen.js")
    const indexPath: string | undefined = FE["/index.html"]
    app.use("/*", async (c, next) => {
      const path: string | undefined = FE[c.req.path]
      if (path) return new Response(Bun.file(path))
      return next()
    })
    if (indexPath) app.get("/*", () => new Response(Bun.file(indexPath)))
    log.info({}, "serving embedded FE from binary manifest")
    return
  }

  app.use("/*", serveStatic({ root: feStaticDir }))
  app.get("/*", serveStatic({ path: `${feStaticDir}/index.html` }))
  log.info({ feStaticDir }, "serving static FE")
}

import { createHash } from "node:crypto"
import {
  ANDROID_FRAME_ANCESTORS,
  ANDROID_PROFILE_ATTRIBUTE,
  ANDROID_PROFILE_HEADER,
  ANDROID_PROFILE_REVISION,
  ANDROID_SHELL_UA,
  advertisedAndroidShell,
  androidDocumentPolicy,
} from "@drive-coding/core/config/android-document"
import { createLogger } from "@drive-coding/core/log"
import { serveStatic } from "@hono/node-server/serve-static"
import type { Hono } from "hono"
import { isBinary } from "../binary.js"

const log = createLogger("backend.server")
// Recognize the generated document prefix and consume quoted attributes as a unit.
const DOCUMENT_HEAD =
  /^[ \t\n\f\r]*(?:<!doctype[ \t\n\f\r]+html>[ \t\n\f\r]*)?(?:<html(?:[ \t\n\f\r](?:[^"'<>]|"[^"]*"|'[^']*')*)?>[ \t\n\f\r]*)?<head(?:[ \t\n\f\r](?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i

function inlineScriptHashes(html: string): string[] {
  // Hash the generated SPA bootstrap. Local frames inherit this policy, so their own
  // inline scripts and event handlers cannot execute even on browsers allowing srcdoc.
  return Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi), ([, script = ""]) =>
    createHash("sha256").update(script.replace(/\r\n?/g, "\n")).digest("base64"),
  )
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
    if (advertisedAndroidShell(c.req.header("User-Agent") ?? "") !== ANDROID_SHELL_UA) return
    if (c.res.status !== 200) return
    c.header("Content-Length", undefined)
    c.header("ETag", undefined)
    // Hono may reuse the current body when updating finalized response headers.
    const headRequest = c.req.method === "HEAD"
    const body = headRequest ? "" : await c.res.clone().text()
    const policy = androidDocumentPolicy(inlineScriptHashes(body))
    const meta = `<meta http-equiv="Content-Security-Policy" ${ANDROID_PROFILE_ATTRIBUTE}="${ANDROID_PROFILE_REVISION}" content="${policy}">`
    // The parser must install this policy before it processes any active content.
    const protectedBody = body.replace(DOCUMENT_HEAD, (head) => `${head}${meta}`)
    const hasProfile = protectedBody !== body
    if (hasProfile) {
      const { headers, status, statusText } = c.res
      c.res = new Response(protectedBody, { headers, status, statusText })
    }
    c.header("Cache-Control", "no-store")
    c.header("Content-Security-Policy", `${policy}${ANDROID_FRAME_ANCESTORS}`, { append: true })
    c.header("Permissions-Policy", "microphone=(self), camera=()")
    c.header(ANDROID_PROFILE_HEADER, hasProfile ? ANDROID_PROFILE_REVISION : undefined)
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

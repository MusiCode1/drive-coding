import { createLogger } from "@drive-coding/core/log"
import { serveStatic } from "@hono/node-server/serve-static"
import type { Hono } from "hono"
import { isBinary } from "../binary.js"

const log = createLogger("backend.server")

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
    c.header("Cache-Control", "no-store")
    c.header(
      "Content-Security-Policy",
      "frame-src 'none'; child-src 'none'; object-src 'none'; frame-ancestors 'none'",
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

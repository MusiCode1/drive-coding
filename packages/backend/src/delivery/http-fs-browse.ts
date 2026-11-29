import { resolve } from "node:path"
import { dcFilesBrowse } from "@drive-coding/project-files/client"
import { browseLocalDirectory } from "@drive-coding/project-files/local"

export { isAbsolutePath, normalizeRealpath } from "@drive-coding/project-files/path"

import { classifySplitPath } from "@drive-coding/project-files/split-classify"
import type { Hono } from "hono"
import type { SplitFileContext } from "../project-files/split-context.js"

// ─── /api/fs/browse ───────────────────────────────────────────────────────────

export function registerFsBrowseHttp(
  app: Hono,
  opts: {
    /**
     * שומר אבטחה opt-in: כשמוגדר, נתיבים מחוץ לבסיס זה מחזירים 403.
     * ניתן להגדיר גם דרך env FS_BROWSE_ALLOWED_BASE.
     * ברירת מחדל: undefined — מאפשר דפדוף בכל ה-filesystem (Q1 decision).
     * realpath נשמר תמיד (הגנת symlink).
     */
    allowedBase?: string
    splitFile?: SplitFileContext
  } = {},
): void {
  // opt-in restriction: opts.allowedBase when set.
  // undefined = allow-all (Q1 decision: default allows everything).
  const allowedBase = opts.allowedBase

  app.get("/api/fs/browse", async (c) => {
    const rawPath = c.req.query("path")
    if (!rawPath) {
      return c.json({ error: "path query param is required" }, 400)
    }
    const showHidden = c.req.query("showHidden") === "true"

    const normalized = resolve(rawPath)
    const split = opts.splitFile
    if (split !== undefined) {
      const route = classifySplitPath(normalized, split.projectRoots, split.beServeRoots)
      if (route === "forbidden") {
        return c.json({ error: "access denied" }, 403)
      }
      if (route === "project") {
        const remote = await dcFilesBrowse(split.filesSocket, {
          path: normalized,
          showHidden,
        })
        if (!remote.ok) {
          if (remote.status === 400) return c.json({ error: "invalid path" }, 400)
          if (remote.status === 415) return c.json({ error: "unsupported directory object" }, 415)
          if (remote.status === 500) return c.json({ error: "cannot read directory" }, 500)
          if (remote.status === 404) return c.json({ error: "path not found" }, 404)
          if (remote.status === 413) return c.json({ error: "response too large" }, 413)
          if (remote.status === 503) return c.json({ error: "file service unavailable" }, 503)
          if (remote.status === 504) return c.json({ error: "file service timeout" }, 504)
          return c.json({ error: "access denied" }, 403)
        }
        return c.json({ path: remote.path, entries: remote.entries })
      }
    }

    const local = await browseLocalDirectory(
      normalized,
      showHidden,
      allowedBase,
      split?.beServeRoots,
    )
    if (local.status === 200) return c.json({ path: local.path, entries: local.entries })
    if (local.status === 403) return c.json({ error: "access denied" }, 403)
    if (local.status === 404) return c.json({ error: "path not found" }, 404)
    return c.json({ error: "cannot read directory" }, 500)
  })
}

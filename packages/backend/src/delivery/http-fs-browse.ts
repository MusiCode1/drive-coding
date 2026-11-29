import { readdir, realpath } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { dcFilesBrowse } from "@drive-coding/project-files/client"
import { isPathUnderRoot } from "@drive-coding/project-files/path"
import { classifySplitPath } from "@drive-coding/project-files/split-classify"
import type { Hono } from "hono"
import type { SplitFileContext } from "../project-files/split-context.js"

// ─── /api/fs/browse ───────────────────────────────────────────────────────────

// שמות-רעש שאינם מתחילים בנקודה אך נחשבים "מוסתרים" כברירת-מחדל.
const NOISE_DIRS = new Set<string>(["node_modules"])

/**
 * "מוסתר" = שם שמתחיל בנקודה (קונבנציית Unix) או שם-רעש מוכר.
 *
 * ⚠️ נקודת-הרחבה (כוונת-תכנון): החתימה async ומקבלת dirent+fullPath **בכוונה** — כדי
 * שזיהוי תכונת-hidden של Windows (FILE_ATTRIBUTE_HIDDEN, שאינה נגזרת מהשם) ייכנס כאן
 * בעתיד בלי לגעת בלולאת-הסינון. כיום אין IO בפועל; ה-Promise נפתר מיד.
 * ה-Windows-detection עצמו נדחה: הוא דורש תלות native או shell-out לכל רשומה,
 * והכרעה כזו רחבה מדי לתיקון שהקובץ הזה עושה. ר' ה-TODO בגוף הפונקציה.
 */
async function isHiddenEntry(
  dirent: import("node:fs").Dirent<string>,
  fullPath: string,
): Promise<boolean> {
  if (dirent.name.startsWith(".")) return true // Unix convention
  if (NOISE_DIRS.has(dirent.name)) return true
  // ── extension point: Windows FILE_ATTRIBUTE_HIDDEN ──
  // TODO(slice-windows-hidden-attr): קרא את תכונת ה-hidden של ה-OS על fullPath כאן.
  // כיום no-op על שמות שאינם dot → תיקיות מוסתרות-ב-attribute ב-Windows עדיין מוצגות.
  void fullPath
  return false
}

/**
 * בודק אם נתיב הוא absolute — cross-platform.
 * ב-Unix: מתחיל ב-"/"
 * ב-Windows: כונן (C:\) או UNC (\\)
 * משמש לבדיקת containment עם path.relative.
 *
 * מיוצא (slice cli-logo-serving) — נצרך גם ע"י http-cli-logo.ts לפתרון נתיב-לוגו
 * יחסי/מוחלט. אל תשכפל את המימוש ואל תשתמש ב-path.isAbsolute — הגרסה הזו מטפלת
 * גם ב-drive של Windows וב-UNC.
 */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\")
}

/**
 * מנרמל פלט realpath של drive-root על Windows.
 * bun async `realpath("D:\\")` מחזיר "D:" (בלי separator), ואז readdir("D:") נכשל
 * ENOENT (drive-relative, לא root). מחזיר את ה-backslash לזיהוי drive-root.
 * anchor $ → רק "X:" מדויק (לא "D:\\Users"). Unix ("/home") ושאר נתיבים — ללא שינוי.
 */
export function normalizeRealpath(real: string): string {
  return /^[a-zA-Z]:$/.test(real) ? `${real}\\` : real
}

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

    // המרה לנתיב אבסולוטי ואז realpath למעקב אחר סימלינקים (הגנת symlink — תמיד)
    let real: string
    try {
      real = normalizeRealpath(await realpath(normalized))
    } catch {
      return c.json({ error: "path not found" }, 404)
    }

    // אבטחה opt-in: בדיקת הכלה רק כש-allowedBase מוגדר.
    // שימוש ב-path.relative (cross-platform): בתוך הבסיס ⟺ relative אינו מתחיל ב-".."
    // ואינו absolute (מטפל ב-"\" וב-"/").
    if (split !== undefined) {
      const allowed = split.beServeRoots.some((root) => isPathUnderRoot(root, real))
      if (!allowed) {
        return c.json({ error: "access denied" }, 403)
      }
    } else if (allowedBase !== undefined) {
      const safeBase = await realpath(allowedBase).catch(() => allowedBase)
      if (real !== safeBase) {
        const rel = relative(safeBase, real)
        const isOutside = rel.startsWith("..") || isAbsolutePath(rel)
        if (isOutside) {
          return c.json({ error: "access denied" }, 403)
        }
      }
    }

    let dirents: import("node:fs").Dirent<string>[]
    try {
      dirents = await readdir(real, { withFileTypes: true, encoding: "utf8" })
    } catch {
      return c.json({ error: "cannot read directory" }, 500)
    }

    // showHidden=true → דלג לגמרי (אין צורך לחשב hidden, ובעתיד גם חוסך IO)
    const visibleDirents = showHidden
      ? dirents
      : (
          await Promise.all(
            dirents.map(async (d) => ({ d, hidden: await isHiddenEntry(d, join(real, d.name)) })),
          )
        )
          .filter((x) => !x.hidden)
          .map((x) => x.d)

    const entries = visibleDirents
      .map((d) => ({
        name: d.name,
        isDir: d.isDirectory() || d.isSymbolicLink(), // מתייחס לסימלינקים כניתנים לניווט
      }))
      .sort((a, b) => {
        // ספריות קודם, אחר כך קבצים, ואז סדר אלפביתי
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
        return a.name.localeCompare(b.name)
      })

    return c.json({ path: real, entries })
  })
}

/**
 * File proxy for local and split project files. The closed MIME allowlist
 * excludes HTML. Split mode routes paths through explicit workspace roots.
 */
import { readFile } from "node:fs/promises"
import { extname, resolve } from "node:path"
import { localFileSize, resolveLocalFilePath } from "@drive-coding/project-files/local"
import { isAbsolutePath } from "@drive-coding/project-files/path"
import { classifySplitPath } from "@drive-coding/project-files/split-classify"
import type { Hono } from "hono"
import { serveRemoteProjectFile } from "../project-files/serve-remote-file.js"
import type { SplitFileContext } from "../project-files/split-context.js"
import { serveAudioFile } from "./http-fs-file-audio.js"

export type { ParsedBytesRange } from "./http-fs-file-range.js"
export { parseBytesRange } from "./http-fs-file-range.js"

export const MAX_FILE_BYTES = 8 * 1024 * 1024 // 8MB
export const MAX_AUDIO_FULL_BYTES = 32 * 1024 * 1024 // 32MB — GET without Range
export const MAX_AUDIO_FILE_BYTES = 512 * 1024 * 1024 // 512MB — file cap when Range is used

/**
 * 🔴 allowlist סגור. אין כאן — ולעולם לא יהיה — text/html או כל סוג שמריץ קוד
 * ב-origin שלנו. הוספת סיומת חדשה מחייבת לשאול: "האם הדפדפן מריץ אותה?"
 */
const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".webm": "audio/webm",
}

/**
 * הסוגים שעבורם charset בכלל רלוונטי. `image/svg+xml` **אינו** כאן בכוונה:
 * פרסר XML מניח UTF-8 בעצמו, ואין סיבה לגעת בו.
 */
const TEXT_EXTS = new Set([".md", ".markdown", ".txt"])

function isAudioContentType(contentType: string): boolean {
  return contentType.startsWith("audio/")
}

/**
 * 🔴 אנחנו **לא מזהים קידוד**. זיהוי (chardet/ICU) הוא היוריסטיקה שהתקנים
 * ממליצים להימנע ממנה. אנחנו **מאמתים הצהרה**: שאלת כן/לא דטרמיניסטית —
 * האם הבתים מרכיבים UTF-8 חוקי. הבתים כבר ביד (נקראו תחת תקרת 8MB) ⇒ אפס IO.
 *
 * למה זה בכלל נדרש: `X-Content-Type-Options: nosniff` (למטה) אוסר על הדפדפן
 * לנחש — ולכן `text/markdown` ללא charset נופל ל-codepage המקומי. זה מה
 * שהמשתמש ראה חי ב-25/08: מסמך UTF-8 עברי שרונדר כ-windows-1255.
 */
function isValidUtf8(bytes: Uint8Array): boolean {
  // BOM של UTF-16 (FF FE / FE FF) — הצהרה מפורשת שזה **לא** UTF-8.
  // ה-decoder ה-fatal היה תופס גם אותו, אבל הבדיקה המפורשת מתעדת את הכוונה.
  const b0 = bytes[0]
  const b1 = bytes[1]
  if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) return false

  try {
    // fatal: true → זורק על כל סדרה לא-חוקית. BOM של UTF-8 (EF BB BF) עובר תקין.
    new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

export function registerFsFileHttp(
  app: Hono,
  opts: {
    /**
     * 🔴 דלתא 4 — פרמטר, לא רק env. שומר אבטחה opt-in: כשמוגדר, נתיבים מחוץ
     * לבסיס → 403. ניתן להגדיר גם דרך env FS_FILE_ALLOWED_BASE.
     * ברירת-מחדל undefined = allow-all (זהה להכרעת Q1 של /api/fs/browse).
     * הפרמטר קיים כדי שהטסט השלילי יהיה בר-הרצה בלי restart של התהליך.
     */
    allowedBase?: string
    splitFile?: SplitFileContext
  } = {},
): void {
  const allowedBase = opts.allowedBase
  const splitFile = opts.splitFile

  app.get("/api/fs/file", async (c) => {
    const uri = c.req.query("uri")
    if (!uri) return c.json({ error: "uri query param is required" }, 400)

    // 🔴 guard מפורש — ה-BE לעולם לא מושך URL מטעם ה-client (SSRF).
    // אותו **דפוס** כמו guard ה-"remote logo URLs" ב-http-cli-logo.ts, ולפני כל
    // resolve/realpath. 🔴 שים לב (ממצא-אביגיל 7): התקדים מחזיר **404**; כאן
    // **400** — ובכוונה. שם ה-URL מגיע מקונפיג מהימן ולכן "לא נמצא" נכון; כאן
    // הוא מגיע מהבקשה ולכן זו **בקשה פסולה**. אל "תיישר" ל-404.
    if (/^https?:\/\//i.test(uri)) {
      return c.json({ error: "remote URLs are not served by the backend" }, 400)
    }

    // 1. file:// URI → נתיב אבסולוטי.
    // 🔴 דלתא 6 — decodeURIComponent זורק URIError על percent-encoding פגום
    // (נמדד: "%zz" → URIError). לא-עטוף = 500 במקום 400.
    let rawPath: string
    if (uri.startsWith("file://")) {
      try {
        rawPath = decodeURIComponent(uri.slice("file://".length))
      } catch {
        return c.json({ error: "malformed uri" }, 400)
      }
    } else if (isAbsolutePath(uri)) {
      rawPath = uri
    } else {
      return c.json({ error: "invalid uri" }, 400)
    }

    // 🔴 ממצא-אביגיל 8 — ה-slice("file://") אינו URL-parsing. שתי תוצאות:
    //   · "file://relative.md" לא היה עובר ב-isAbsolutePath ⇒ resolve מול cwd של ה-BE
    //   · "file:///C:/x.md" מתפרק על Windows, למרות שאנחנו מייבאים דווקא את שני
    //     ה-helpers מודעי-Windows.
    // לכן: **אותה בדיקת-אבסולוטיות חלה גם על ענף ה-file://**. אין מסלול שעוקף אותה.
    if (!isAbsolutePath(rawPath)) {
      return c.json({ error: "uri must resolve to an absolute path" }, 400)
    }

    // 2. allowlist סיומות — לפני כל IO. הסיומת קובעת את ה-Content-Type; אין sniffing.
    const ext = extname(rawPath).toLowerCase()
    const contentType = EXT_TO_CONTENT_TYPE[ext]
    if (contentType === undefined) {
      return c.json({ error: "unsupported file type" }, 415)
    }

    const normalized = resolve(rawPath)
    if (splitFile !== undefined) {
      const route = classifySplitPath(normalized, splitFile.projectRoots, splitFile.beServeRoots)
      if (route === "forbidden") {
        return c.json({ error: "access denied" }, 403)
      }
      if (route === "project") {
        return serveRemoteProjectFile(c, normalized, splitFile, contentType)
      }
    }

    const local = await resolveLocalFilePath(normalized, allowedBase, splitFile?.beServeRoots)
    if (local.status === 403) return c.json({ error: "access denied" }, 403)
    if (local.status !== 200) return c.json({ error: "file not found" }, 404)
    const real = local.path
    const size = await localFileSize(real)
    if (size === undefined) return c.json({ error: "file not found" }, 404)

    if (isAudioContentType(contentType)) {
      const rangeHeader = c.req.header("Range")
      const hasRange = rangeHeader !== undefined && rangeHeader.trim() !== ""
      const maxCap = hasRange ? MAX_AUDIO_FILE_BYTES : MAX_AUDIO_FULL_BYTES
      if (size > maxCap) {
        return c.json({ error: "file too large" }, 413)
      }
      return serveAudioFile(real, size, contentType, rangeHeader)
    }

    if (size > MAX_FILE_BYTES) {
      return c.json({ error: "file too large" }, 413)
    }

    const bytes = new Uint8Array(await readFile(real))
    // Text is served as UTF-8 only after validation. Other encodings remain downloadable.
    let effectiveContentType = contentType
    if (TEXT_EXTS.has(ext)) {
      effectiveContentType = isValidUtf8(bytes)
        ? `${contentType}; charset=utf-8`
        : "application/octet-stream"
    }

    const headers: Record<string, string> = {
      "Content-Type": effectiveContentType,
      // bytes.length ולא size מ-stat — הקובץ יכול להשתנות בין stat ל-readFile.
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-cache",
      // 🔴 מונע רינדור-כדף גם אם סוג כלשהו יפורש כ-HTML ע"י דפדפן סורר.
      "X-Content-Type-Options": "nosniff",
    }
    if (ext === ".svg") {
      // 🔴 ממצא-אביגיל 9 — טווח מדויק: ה-CSP מגן **רק על ניווט ישיר** ל-endpoint.
      // במסלול ה-FE (fetch → blob:) ה-headers של ה-response **נזרקים**, ולכן ה-CSP
      // אינו נוסע עם ה-blob. זה לא חור: SVG ב-<img> רץ ב-secure-static-mode ממילא.
      headers["Content-Security-Policy"] = "script-src 'none'; sandbox"
    }

    return new Response(bytes, { status: 200, headers })
  })
}

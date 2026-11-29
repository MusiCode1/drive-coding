/**
 * נקודות קצה HTTP — תמיכה בהיסטוריית סשנים (fe-fetch-sessions מעודכן).
 *
 *   GET  /api/projects   — רשימת פרויקטים מוכרים (מה-registry)
 *   GET  /api/recordings/:id  — מגיש בתי אודיו גולמיים
 *   POST /api/recordings      — מעלה ושומר אודיו
 *
 * הוסר (fe-fetch-sessions):
 *   GET /api/projects/:cwdHash/sessions — סשנים עכשיו נמשכים בצד ה-FE דרך ACP WS
 *   GET /api/sessions                  — תצוגת איחוד הוסרה; ראה sessions-ws.ts ב-FE
 *
 * cwdHash = SHA-256(cwd) מקודד כ-base64url (בטוח ל-URL, ללא ריפוד).
 */

import type { Hono } from "hono"
import type { RecordingsStore } from "../app/recordings-store.js"
import type { SessionHistoryStore } from "../history/session-history-store.js"
import { registerProjectDeleteRoute, registerProjectsListRoute } from "./http-projects-api.js"

// ─── /api/projects ────────────────────────────────────────────────────────────

export function registerProjectsHttp(
  app: Hono,
  deps: {
    sessionHistoryStore: SessionHistoryStore
  },
): void {
  registerProjectsListRoute(app, deps.sessionHistoryStore)
  registerProjectDeleteRoute(app, deps.sessionHistoryStore)
}

// ─── /api/recordings/:id ─────────────────────────────────────────────────────

export function registerRecordingsHttp(
  app: Hono,
  deps: { recordingsStore: RecordingsStore },
): void {
  app.get("/api/recordings/:id", async (c) => {
    const id = c.req.param("id")
    const recording = await deps.recordingsStore.get(id)

    if (!recording) {
      return c.json({ error: "recording not found" }, 404)
    }

    return new Response(recording.bytes, {
      status: 200,
      headers: { "Content-Type": recording.mimeType },
    })
  })
}

// ─── POST /api/recordings ─────────────────────────────────────────────────────

/**
 * POST /api/recordings — מעלה ושומר הקלטת אודיו.
 *
 * Slice 10 Phase 1: ה-FE מעלה אודיו ברקע במקביל לתמלול (STT).
 *
 * גוף הבקשה (Body): { audioBase64: string, mimeType: string }
 * תגובה (Response): { id: string }
 */
export function registerRecordingsPostHttp(
  app: Hono,
  deps: { recordingsStore: RecordingsStore },
): void {
  app.post("/api/recordings", async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: "invalid json" }, 400)
    }

    const { audioBase64, mimeType } = body as Record<string, unknown>

    if (typeof audioBase64 !== "string" || !audioBase64) {
      return c.json({ error: "audioBase64 is required" }, 400)
    }
    if (typeof mimeType !== "string" || !mimeType) {
      return c.json({ error: "mimeType is required" }, 400)
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(Buffer.from(audioBase64, "base64"))
    } catch {
      return c.json({ error: "invalid base64" }, 400)
    }

    const { id } = await deps.recordingsStore.save(bytes, mimeType)
    return c.json({ id }, 201)
  })
}

export { isAbsolutePath, normalizeRealpath, registerFsBrowseHttp } from "./http-fs-browse.js"

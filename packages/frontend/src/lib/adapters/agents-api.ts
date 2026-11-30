/**
 * agents-api.ts — לקוח REST מינימלי עבור /api/agents.
 *
 * מספיק בדיוק כדי לתמוך ב: יצירת סוכן, קבלת מידע על הסוכן, מחיקת סוכן.
 * ללא ניסיונות חוזרים, ללא וולידציית סכמה — נתיב מהיר ל-v2.
 */

import type { MachineStats } from "@drive-coding/core"
import { withTimeout } from "@drive-coding/core/async/with-timeout"
import { VIEWER_ID_HEADER, type ViewerTarget } from "@drive-coding/core/session"
import { beUrl } from "$lib/util/be-url"

export { getAgent, listAgents } from "./agent-read-api"

const AGENTS_API_TIMEOUT_MS = 10000 // קריאות API קצרות; BE מקומי בדר"כ < 1s

export type CreateAgentInput = {
  cwd: string
  cliKind: string
  modelOverride?: string | null
  existingSessionId?: string
  // slice project-system-prompt: פרומפט-מערכת פר-פרויקט, מתווסף (append) בתוך provider.
  systemPrompt?: string | null
}

export type CreateAgentResponse = {
  agentId: string
  acpSessionId?: string
  status: string
}

export async function createAgent(
  input: CreateAgentInput,
  signal?: AbortSignal,
  apiBase?: string,
): Promise<CreateAgentResponse> {
  const res = await withTimeout(
    (s) =>
      fetch(agentsUrl(apiBase), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal: s,
      }),
    AGENTS_API_TIMEOUT_MS,
    { signal, label: "createAgent" },
  )
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`createAgent failed: ${res.status} ${body}`)
  }
  return (await res.json()) as CreateAgentResponse
}

/** notifySessionAttached — PATCH acpSessionId (+ optional cwd/replace); replaces POST …/session-attached. */
export async function notifySessionAttached(
  agentId: string,
  sessionId: string,
  opts?: { replace?: boolean; cwd?: string; apiBase?: string; signal?: AbortSignal },
): Promise<void> {
  await patchAgent(
    agentId,
    {
      acpSessionId: sessionId,
      ...(opts?.replace ? { replace: true } : {}),
      ...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
    },
    opts?.signal,
    opts?.apiBase,
  )
}

export async function deleteAgent(agentId: string, apiBase?: string): Promise<void> {
  const res = await withTimeout(
    (s) => fetch(agentsUrl(apiBase, agentId), { method: "DELETE", signal: s }),
    AGENTS_API_TIMEOUT_MS,
    { label: "deleteAgent" },
  )
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`deleteAgent failed: ${res.status} ${body}`)
  }
}

/** PATCH body — 1:1 with `PatchAgentInput` in http-agents.ts (`replace` is control-only). */
export type PatchAgentBody = {
  title?: string | null
  titleManual?: boolean
  userNotes?: string
  persistent?: boolean
  acpSessionId?: string
  status?: "ready"
  cwd?: string
  replace?: boolean
}

/**
 * עדכון גנרי של agent דרך PATCH /api/agents/:id — דלת אחת (slice agent-patch-unify).
 * best-effort אצל הקורא (slice session-title-in-process-list — הדגם הראשון).
 */
export async function patchAgent(
  agentId: string,
  patch: PatchAgentBody,
  signal?: AbortSignal,
  apiBase?: string,
): Promise<void> {
  const res = await withTimeout(
    (s) =>
      fetch(agentsUrl(apiBase, agentId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
        signal: s,
      }),
    AGENTS_API_TIMEOUT_MS,
    { signal, label: "patchAgent" },
  )
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`patchAgent failed: ${res.status} ${body}`)
  }
}

/**
 * משנה את דגל הנעיצה (persistent) של agent — שדה-משתמש, דרך PATCH הגנרי
 * (slice agent-patch-unify, C3). מבטל את POST …/persistent — אותה חתימה ציבורית.
 */
export async function setAgentPersistent(agentId: string, persistent: boolean): Promise<void> {
  await patchAgent(agentId, { persistent })
}

/**
 * postPresence — POST /api/agents/:id/presence (slice liveness C3).
 *
 * סימן-החיים היחיד שאינו ניתן לזיוף (§2 בבריף): ה-FE שולח heartbeat אחד בכל
 * מחזור-גלוי. התגובה נושאת את מצב-הבעלות (agent.attached / agent.via) כדי שה-FE
 * יזהה אובדן-בעלות ויחזור אליו, ואת מדדי-המכונה. timeout קצר (לא ממתינים ל-10ש׳
 * של קריאות API רגילות — heartbeat כושל חייב להיכשל מהר כדי שהבאנר יופיע בזמן).
 */
export type PresenceResponse = {
  ok: boolean
  agent: {
    pid: number | null
    attached: boolean
    busy: boolean
    lastMessageAt: number | null
    lastSeenAt: number | null
    via: "ws" | "http" | null
  } | null
  machine: MachineStats | null
}

function agentsUrl(apiBase: string | undefined, agentId?: string): string {
  const path = agentId === undefined ? "/api/agents" : `/api/agents/${encodeURIComponent(agentId)}`
  return apiBase === undefined ? beUrl(path) : apiBase + path
}

export async function detachViewer(
  target: ViewerTarget,
  fetcher = (url: string, init?: RequestInit) => fetch(url, init),
  headers: Record<string, string> = { [VIEWER_ID_HEADER]: target.viewerId },
): Promise<void> {
  const response = await fetcher(`${agentsUrl(target.apiBase, target.agentId)}/viewer`, {
    method: "DELETE",
    headers,
    keepalive: true,
  })
  if (!response.ok) throw new Error(`detachViewer failed: ${response.status}`)
}

const PRESENCE_TIMEOUT_MS = 5000

export async function postPresence(
  target: ViewerTarget,
  signal: AbortSignal,
): Promise<PresenceResponse> {
  const res = await withTimeout(
    (s) =>
      fetch(`${agentsUrl(target.apiBase, target.agentId)}/presence`, {
        method: "POST",
        headers: { [VIEWER_ID_HEADER]: target.viewerId },
        signal: s,
      }),
    PRESENCE_TIMEOUT_MS,
    { signal, label: "postPresence" },
  )
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`postPresence failed: ${res.status} ${body}`)
  }
  return (await res.json()) as PresenceResponse
}

/**
 * system-api.ts — לקוח REST מינימלי עבור מדדי-מכונה (GET /api/diag → שדה machine).
 *
 * מחקה את agents-api.ts: withTimeout + beUrl. ללא ניסיונות חוזרים, ללא וולידציית
 * סכמה — נתיב מהיר (עקבי עם agents-api). ─── system ─── (slice-be-machine-stats Commit 2)
 */

import { DiagProcessesResponse, type MachineStats } from "@drive-coding/core"
import { withTimeout } from "@drive-coding/core/async/with-timeout"
import { beUrl } from "$lib/util/be-url"

const SYSTEM_API_TIMEOUT_MS = 10000

async function getSystemJson(
  url: string,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const res = await withTimeout((s) => fetch(beUrl(url), { signal: s }), timeoutMs, {
    signal,
    label,
  })
  if (!res.ok) throw new Error(`${label} failed: ${res.status}`)
  return res.json()
}

/** מושך מדדי-מכונה מה-BE (GET /api/diag → שדה machine). */
export async function getMachineStats(signal?: AbortSignal): Promise<MachineStats> {
  const body = (await getSystemJson("/api/diag", SYSTEM_API_TIMEOUT_MS, "getMachineStats", signal)) as {
    machine?: MachineStats
  }
  if (!body.machine) {
    throw new Error("getMachineStats failed: missing machine field in /api/diag response")
  }
  return body.machine
}

/** Fetch and validate the process diagnostic snapshot. */
export function getProcessDiag(signal?: AbortSignal): Promise<DiagProcessesResponse> {
  return getSystemJson("/api/diag/processes", 5000, "getProcessDiag", signal).then((body) =>
    DiagProcessesResponse.assert(body),
  )
}

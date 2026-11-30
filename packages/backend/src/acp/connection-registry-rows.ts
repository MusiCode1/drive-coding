/**
 * connection-registry-rows.ts — derive attached/via/lastSeenAt from the connection set.
 */
import type { ViewerVia } from "./connection-registry.js"

export type ViewerSetEntry = {
  viewers: Map<string, { via: ViewerVia; lastSeenAt: number }>
  attached: boolean
}

export function syncAttached(e: ViewerSetEntry): void {
  e.attached = e.viewers.size > 0
}

export function deriveVia(e: ViewerSetEntry): ViewerVia | null {
  for (const row of e.viewers.values()) {
    if (row.via === "ws") return "ws"
  }
  for (const row of e.viewers.values()) {
    if (row.via === "http") return "http"
  }
  return null
}

export function deriveLastSeenAt(e: ViewerSetEntry): number | null {
  if (e.viewers.size === 0) return null
  let max = 0
  for (const row of e.viewers.values()) {
    if (row.lastSeenAt > max) max = row.lastSeenAt
  }
  return max
}

/**
 * terminal-nav.ts — URLs and window navigation for the standalone terminal tab.
 */

import { env } from "$env/dynamic/public"
import { readSessionTransport } from "$lib/session/session-transport-read"
import { sessionPathWithTransport } from "$lib/session/session-url"
import type { Settings } from "$lib/view-models/settings.svelte"

export function chatBackPath(opts: {
  cliKind: string | null
  sessionId: string | null
  settings: Settings
}): string {
  const transport = readSessionTransport({
    env: env.PUBLIC_SESSION_TRANSPORT,
    stored: opts.settings.sessionTransport,
  })
  if (!opts.cliKind || !opts.sessionId) return "/chat"
  return sessionPathWithTransport(opts.cliKind, opts.sessionId, transport)
}

/**
 * Allow only same-app chat back-links from the `back` query param.
 * Rejects external origins, protocol-relative URLs, and non-chat paths.
 */
export function safeChatBackHref(raw: string | null | undefined, fallback = "/chat"): string {
  if (raw == null) return fallback
  const trimmed = raw.trim()
  if (trimmed === "" || trimmed !== raw) return fallback
  if (trimmed.includes("\\") || trimmed.includes("://") || trimmed.includes(":")) return fallback
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback
  try {
    const url = new URL(trimmed, "http://local.invalid")
    const path = `${url.pathname}${url.search}`
    if (!path.startsWith("/chat")) return fallback
    if (path.includes("..")) return fallback
    return path
  } catch {
    return fallback
  }
}

export function terminalPageHref(
  agentId: string,
  opts?: { autoOpen?: boolean; back?: string },
): string {
  const params = new URLSearchParams()
  if (opts?.autoOpen) params.set("open", "1")
  if (opts?.back) params.set("back", safeChatBackHref(opts.back))
  const q = params.toString()
  return `/terminal/${encodeURIComponent(agentId)}${q ? `?${q}` : ""}`
}

export function openTerminalInNewTab(href: string): void {
  window.open(href, "_blank", "noopener,noreferrer")
}

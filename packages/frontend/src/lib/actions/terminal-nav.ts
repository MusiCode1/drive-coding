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

export function terminalPageHref(
  agentId: string,
  opts?: { autoOpen?: boolean; back?: string },
): string {
  const params = new URLSearchParams()
  if (opts?.autoOpen) params.set("open", "1")
  if (opts?.back) params.set("back", opts.back)
  const q = params.toString()
  return `/terminal/${encodeURIComponent(agentId)}${q ? `?${q}` : ""}`
}

export function openTerminalInNewTab(href: string): void {
  window.open(href, "_blank", "noopener,noreferrer")
}

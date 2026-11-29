/**
 * terminal-nav.ts — URLs and window navigation for the standalone terminal tab.
 */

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
    if (url.pathname !== "/chat" && !url.pathname.startsWith("/chat/")) return fallback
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

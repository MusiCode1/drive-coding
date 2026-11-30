import type { AgentPublic } from "@drive-coding/core"

export function formatAgentCreatedAt(iso: string): string {
  if (!iso) return ""
  try {
    return new Date(iso).toLocaleString("he-IL", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return iso
  }
}

export function agentStatusColor(status: AgentPublic["status"]): string {
  switch (status) {
    case "ready":
      return "var(--accent)"
    case "busy":
      return "var(--accent)"
    case "starting":
      return "var(--fg-muted, var(--fg-dim))"
    case "crashed":
    case "closed":
      return "var(--recording)"
    default:
      return "var(--fg-dim)"
  }
}

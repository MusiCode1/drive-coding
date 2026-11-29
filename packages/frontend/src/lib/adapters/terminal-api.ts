/**
 * terminal-api.ts — REST client for standalone session terminal (slice standalone-terminal).
 */

import { beUrl } from "$lib/util/be-url"

export type TerminalDescriptor = {
  id: string
  machine: string
  cwd: string
}

export type AgentTerminalState =
  | { state: "available" }
  | { state: "ended" }
  | { state: "running"; terminal: TerminalDescriptor }

/**
 * GET without side effects — returns whether the terminal API is enabled for this agent.
 * Fail-open silent: any error, 404, or disabled → false (menu stays hidden).
 */
export async function probeAgentTerminalEnabled(
  agentId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const res = await fetch(beUrl(`/api/agents/${encodeURIComponent(agentId)}/terminal`), {
      signal,
    })
    if (res.status === 404) return false
    if (!res.ok) return false
    const body = (await res.json()) as { state?: string }
    return body.state === "available" || body.state === "running" || body.state === "ended"
  } catch {
    return false
  }
}

export async function getAgentTerminalState(
  agentId: string,
  signal?: AbortSignal,
): Promise<AgentTerminalState> {
  const res = await fetch(beUrl(`/api/agents/${encodeURIComponent(agentId)}/terminal`), {
    signal,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`getAgentTerminalState failed: ${res.status} ${body}`)
  }
  return (await res.json()) as AgentTerminalState
}

export async function openAgentTerminal(
  agentId: string,
  signal?: AbortSignal,
): Promise<TerminalDescriptor> {
  const res = await fetch(beUrl(`/api/agents/${encodeURIComponent(agentId)}/terminal`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`openAgentTerminal failed: ${res.status} ${body}`)
  }
  return (await res.json()) as TerminalDescriptor
}

export async function deleteTerminalSession(
  terminalId: string,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(beUrl(`/api/terminals/${encodeURIComponent(terminalId)}`), {
    method: "DELETE",
    signal,
  })
  if (res.status === 204) return
  const body = await res.text().catch(() => "")
  throw new Error(`deleteTerminalSession failed: ${res.status} ${body}`)
}

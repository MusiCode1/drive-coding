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

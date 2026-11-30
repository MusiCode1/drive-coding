import { readFileSync } from "node:fs"
import { parseProcStatLine } from "@drive-coding/core"

export type AgentProcIdentity = { pid: number; starttime: number }

const byAgent = new Map<string, AgentProcIdentity>()

function captureFromPid(agentId: string, pid: number): void {
  const stat = parseProcStatLine(readFileSync(`/proc/${pid}/stat`, "utf8"))
  if (!stat) {
    byAgent.delete(agentId)
    return
  }
  byAgent.set(agentId, { pid, starttime: stat.starttime })
}

export function captureAgentProcessIdentity(agentId: string, pid: number | null | undefined): void {
  if (pid == null || !Number.isInteger(pid) || pid <= 0) {
    byAgent.delete(agentId)
    return
  }
  try {
    captureFromPid(agentId, pid)
  } catch {
    byAgent.delete(agentId)
  }
}

export function getAgentProcessIdentity(agentId: string): AgentProcIdentity | undefined {
  return byAgent.get(agentId)
}

export function clearAgentProcessIdentity(agentId: string): void {
  byAgent.delete(agentId)
}

/** Test helper — inject captured identity without reading /proc. */
export function setAgentProcessIdentityForTests(
  agentId: string,
  identity: AgentProcIdentity | undefined,
): void {
  if (identity === undefined) byAgent.delete(agentId)
  else byAgent.set(agentId, identity)
}
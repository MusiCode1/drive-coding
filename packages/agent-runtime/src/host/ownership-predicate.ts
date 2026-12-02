import type { LauncherRegistryEntry } from "./launcher-registry.js"

export function ownershipMatchesEntry(
  agentId: string,
  entry: LauncherRegistryEntry | undefined,
  show: { active: boolean; invocationId: string },
): entry is LauncherRegistryEntry {
  return (
    entry !== undefined &&
    entry.agentId === agentId &&
    entry.unit === unitForAgent(agentId) &&
    show.active &&
    show.invocationId === entry.invocationId
  )
}

export function unitForAgent(agentId: string): string {
  return `dc-agent@${agentId}.service`
}

import { spawnSync } from "node:child_process"
import type { LauncherControlResponse } from "../client/control-protocol.js"
import { type LauncherRegistryEntry, readRegistryEntry } from "./launcher-registry.js"
import { ownershipMatchesEntry, unitForAgent } from "./ownership-predicate.js"

export type UnitShowResult = { status: number | null; stdout: string }

export type OwnershipAttachDeps = {
  stateDir: string
  showUnit: (unit: string) => UnitShowResult
  readEntry?: (agentId: string) => LauncherRegistryEntry | undefined
}

function defaultShowUnit(unit: string): UnitShowResult {
  const result = spawnSync(
    "/usr/bin/systemctl",
    ["show", "--property=ActiveState", "--property=InvocationID", unit],
    { encoding: "utf8", timeout: 2_000 },
  )
  return { status: result.status, stdout: result.stdout ?? "" }
}

/** Verify registry + systemd unit before accepting an alive socket as attach. */
export function ownershipAttach(
  agentId: string,
  deps: OwnershipAttachDeps,
): LauncherControlResponse {
  const read = deps.readEntry ?? ((id) => readRegistryEntry(deps.stateDir, id))
  const entry = read(agentId)
  const unit = unitForAgent(agentId)
  if (entry === undefined || entry.agentId !== agentId || entry.unit !== unit) {
    return { ok: false, error: "socket present without launcher ownership" }
  }
  const result = deps.showUnit(unit)
  const properties = result.stdout.split("\n")
  if (
    result.status !== 0 ||
    !ownershipMatchesEntry(agentId, entry, {
      active: properties.includes("ActiveState=active"),
      invocationId:
        properties.find((property) => property.startsWith("InvocationID="))?.slice(13) ?? "",
    })
  ) {
    return { ok: false, error: "socket unit ownership could not be verified" }
  }
  return { ok: true, outcome: "attached", invocationId: entry.invocationId, unit: entry.unit }
}

export const productionOwnershipDeps = (stateDir: string): OwnershipAttachDeps => ({
  stateDir,
  showUnit: defaultShowUnit,
})

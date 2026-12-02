import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type LauncherRegistryEntry = {
  agentId: string
  invocationId: string
  unit: string
}

export function registryDir(root: string): string {
  return join(root, "registry")
}

export function readRegistryEntry(root: string, agentId: string): LauncherRegistryEntry | undefined {
  const file = join(registryDir(root), `${agentId}.json`)
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof parsed !== "object" || parsed === null) return undefined
    const o = parsed as Record<string, unknown>
    if (
      typeof o.agentId === "string" &&
      typeof o.invocationId === "string" &&
      typeof o.unit === "string"
    ) {
      return { agentId: o.agentId, invocationId: o.invocationId, unit: o.unit }
    }
    return undefined
  } catch {
    return undefined
  }
}

export function writeRegistryEntry(root: string, entry: LauncherRegistryEntry): void {
  const dir = registryDir(root)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `${entry.agentId}.json`)
  const tmp = join(dir, `${entry.agentId}.${process.pid}.tmp`)
  const body = `${JSON.stringify(entry)}\n`
  writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 })
  renameSync(tmp, file)
}

export function removeRegistryEntry(root: string, agentId: string): void {
  try {
    unlinkSync(join(registryDir(root), `${agentId}.json`))
  } catch {
    // already gone
  }
}
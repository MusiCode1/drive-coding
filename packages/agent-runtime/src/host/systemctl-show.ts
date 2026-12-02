import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export class UnitShowTimeout extends Error {}

export type UnitShowRow = {
  active: boolean
  invocationId: string
  controlGroup: string
  mainPid: number | null
}

function finalizeRow(row: Partial<UnitShowRow>): UnitShowRow {
  return {
    active: row.active === true,
    invocationId: row.invocationId ?? "",
    controlGroup: row.controlGroup ?? "",
    mainPid: row.mainPid ?? null,
  }
}

/** Associate properties with the Id reported in each systemd unit block. */
export function parseSystemctlShow(stdout: string): Map<string, UnitShowRow> {
  const units = new Map<string, UnitShowRow>()
  for (const block of stdout.trim().split(/\n\s*\n/)) {
    const properties = new Map<string, string>()
    for (const line of block.split("\n")) {
      const separator = line.indexOf("=")
      if (separator > 0) properties.set(line.slice(0, separator), line.slice(separator + 1))
    }
    const id = properties.get("Id")
    if (!id) continue
    const pid = Number(properties.get("MainPID"))
    units.set(
      id,
      finalizeRow({
        active: properties.get("ActiveState") === "active",
        invocationId: properties.get("InvocationID"),
        controlGroup: properties.get("ControlGroup"),
        mainPid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
      }),
    )
  }
  return units
}

const SHOW_PROPS = "Id,ActiveState,InvocationID,ControlGroup,MainPID"

/** One `systemctl show` for up to 32 units; `timeoutMs` applies to the whole exec. */
export async function systemctlShowBatch(
  units: string[],
  opts?: { user?: boolean; timeoutMs?: number },
): Promise<Map<string, UnitShowRow>> {
  if (units.length === 0) return new Map()
  const timeoutMs = Math.max(1, opts?.timeoutMs ?? 400)
  const prefix = opts?.user ? ["--user"] : []
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/systemctl",
      [...prefix, "show", ...units, `--property=${SHOW_PROPS}`],
      { timeout: timeoutMs, maxBuffer: 512 * 1024 },
    )
    return parseSystemctlShow(stdout)
  } catch (error) {
    if (error instanceof Error && "killed" in error && error.killed === true) {
      throw new UnitShowTimeout("systemctl show exceeded its deadline")
    }
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string") {
      return parseSystemctlShow(error.stdout)
    }
    return new Map()
  }
}

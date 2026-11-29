/**
 * Pure /proc parsers — no IO. Shared by BE and agent-runtime collectors.
 */

export type ParsedProcStat = {
  pid: number
  comm: string
  ppid: number
  utime: number
  stime: number
  starttime: number
}

/** Parse the first line of /proc/&lt;pid&gt;/stat. Returns undefined on mismatch. */
export function parseProcStatLine(line: string): ParsedProcStat | undefined {
  const trimmed = line.trim()
  const open = trimmed.indexOf("(")
  const close = trimmed.indexOf(")", open + 1)
  if (open === -1 || close === -1) return undefined
  const pid = Number(trimmed.slice(0, open).trim())
  const comm = trimmed.slice(open + 1, close)
  const rest = trimmed
    .slice(close + 2)
    .trim()
    .split(/\s+/)
  if (!Number.isInteger(pid) || pid <= 0 || rest.length < 20) return undefined
  const ppid = Number(rest[1])
  const utime = Number(rest[11])
  const stime = Number(rest[12])
  const starttime = Number(rest[19])
  if (
    !Number.isInteger(pid) ||
    !Number.isInteger(ppid) ||
    !Number.isFinite(utime) ||
    !Number.isFinite(stime) ||
    !Number.isFinite(starttime)
  ) {
    return undefined
  }
  return { pid, comm, ppid, utime, stime, starttime }
}

/** VmRSS in bytes from /proc/&lt;pid&gt;/status. Zero RSS returns 0 (ok), not missing. */
export function parseVmRssBytesFromStatus(content: string): number | undefined {
  for (const line of content.split("\n")) {
    if (!line.startsWith("VmRSS:")) continue
    const match = line.match(/VmRSS:\s+(\d+)\s+kB/i)
    if (!match?.[1]) return undefined
    const kb = Number(match[1])
    if (!Number.isFinite(kb) || kb < 0) return undefined
    return kb * 1024
  }
  return undefined
}

/** CPU percent: 100 × Δ(utime+stime) / (clkTck × ΔmonotonicSec). Can exceed 100. */
export function cpuPercentFromDelta(
  prev: { utime: number; stime: number; monoNs: bigint },
  next: { utime: number; stime: number; monoNs: bigint },
  clkTck: number,
): number | undefined {
  if (clkTck <= 0) return undefined
  const dTick = next.utime + next.stime - (prev.utime + prev.stime)
  const dNs = next.monoNs - prev.monoNs
  if (dNs <= 0n || dTick < 0) return undefined
  const dSec = Number(dNs) / 1e9
  if (dSec <= 0) return undefined
  const pct = (100 * dTick) / (clkTck * dSec)
  if (!Number.isFinite(pct)) return undefined
  return Math.round(pct * 10) / 10
}

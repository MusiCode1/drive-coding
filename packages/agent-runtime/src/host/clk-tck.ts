import { execFileSync } from "node:child_process"

let cached: number | undefined

export function linuxClkTck(): number {
  if (cached !== undefined) return cached
  try {
    const out = execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8", timeout: 50 }).trim()
    const n = Number(out)
    cached = Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    cached = 0
  }
  return cached
}

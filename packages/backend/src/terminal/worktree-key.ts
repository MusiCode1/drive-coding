import { execFileSync } from "node:child_process"

/** Git repo root, or the normalized cwd when not inside a repository. */
export function resolveWorktreeKey(cwd: string): string {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    return cwd
  }
}

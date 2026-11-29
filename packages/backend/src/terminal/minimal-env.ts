/** Env keys safe to pass into an interactive user shell. Everything else is stripped. */
const SHELL_ENV_ALLOW = new Set([
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SHELL",
  "PWD",
  "EDITOR",
  "VISUAL",
])

const FORBIDDEN_SUBSTRINGS = [
  "DC_MASTER_KEY",
  "DC_SCOPE_SECRET",
  "API_KEY",
  "SECRET",
  "TOKEN",
  "PASSWORD",
]

/**
 * Build a minimal environment for the tmux server / attached shell.
 * Negative control in tests: passing full `process.env` must surface forbidden keys.
 */
export function buildMinimalShellEnv(base: NodeJS.ProcessEnv, cwd: string): Record<string, string> {
  const out: Record<string, string> = { TERM: "xterm-256color", PWD: cwd }
  for (const key of SHELL_ENV_ALLOW) {
    const v = base[key]
    if (v !== undefined && v !== "") out[key] = v
  }
  if (out.HOME === undefined) {
    const home = base.HOME ?? "/tmp"
    out.HOME = home
  }
  if (out.PATH === undefined) {
    out.PATH = "/usr/local/bin:/usr/bin:/bin"
  }
  return out
}

/** True when a launch mistakenly inherited a secret-heavy env var. */
export function shellEnvLeaksSecrets(env: Record<string, string>): string | undefined {
  for (const [key, val] of Object.entries(env)) {
    for (const sub of FORBIDDEN_SUBSTRINGS) {
      if (key.includes(sub) || val.includes(sub)) return key
    }
  }
  return undefined
}

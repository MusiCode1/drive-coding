import { type LaunchCredential } from "./launch-credential.js"

export type LauncherLaunchRequest = { op: "launch" } & Pick<
  LaunchCredential,
  "agentId" | "cliKind" | "cwd" | "modelOverride" | "intent" | "agentEnv"
>

export type LauncherControlRequest =
  | LauncherLaunchRequest
  | { op: "stop"; agentId: string }
  | { op: "ping" }

export type LauncherControlResponse =
  | {
      ok: true
      outcome?: "launched" | "attached" | "gone"
      invocationId?: string
      unit?: string
    }
  | { ok: false; error: string }

export function encodeControlRequest(req: LauncherControlRequest): string {
  return `${JSON.stringify(req)}\n`
}

export function parseControlResponse(line: string): LauncherControlResponse {
  const parsed: unknown = JSON.parse(line)
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("invalid launcher response")
  }
  const o = parsed as Record<string, unknown>
  if (o.ok === true) {
    const outcome =
      o.outcome === "launched" || o.outcome === "attached" || o.outcome === "gone"
        ? o.outcome
        : undefined
    return {
      ok: true,
      outcome,
      invocationId: typeof o.invocationId === "string" ? o.invocationId : undefined,
      unit: typeof o.unit === "string" ? o.unit : undefined,
    }
  }
  if (o.ok === false && typeof o.error === "string") {
    return { ok: false, error: o.error }
  }
  throw new Error("invalid launcher response shape")
}
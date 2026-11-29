type LaunchProbe =
  | { state: "alive" }
  | { state: "wedged" }
  | { state: "stale" }
  | { state: "absent" }
  | { state: "unknown"; code?: string }

export type LaunchDecision<Live extends { state: "alive" }> =
  | { action: "attached"; probe: Live }
  | { action: "gone" }
  | { action: "failed"; reason: string }
  | { action: "launch" }

/** Pure attach/launch branch after a socket probe — same order as `launchOrAttachAgent`. */
export function decideAfterProbe<Live extends { state: "alive" }>(
  probe: Live | Exclude<LaunchProbe, { state: "alive" }>,
  intent: "attachOnly" | undefined,
): LaunchDecision<Live> {
  if (probe.state === "alive") {
    return { action: "attached", probe }
  }
  if (probe.state !== "stale" && probe.state !== "absent") {
    const detail =
      probe.state === "wedged"
        ? "bound but not responding"
        : `probe failed (${probe.code ?? "no code"})`
    return {
      action: "failed",
      reason: `cannot confirm the socket is free: ${detail}`,
    }
  }
  if (intent === "attachOnly") return { action: "gone" }
  return { action: "launch" }
}

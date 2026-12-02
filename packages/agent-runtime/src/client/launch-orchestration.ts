import type { SocketProbe } from "../sockets/agent-sockets.js"
import { decideAfterProbe } from "./launch-decision.js"

export type LaunchStopResult<T> = { stop: true; value: T }
export type LaunchContinue = { stop: false }

export type LaunchRouteResult<T> = LaunchStopResult<T> | LaunchContinue

/**
 * Shared probe → decision routing for local ownership paths.
 * Callers handle attach validation, env size, and start in the launch branch.
 */
export function routeLaunchAfterProbe<T>(
  probe: SocketProbe,
  intent: "attachOnly" | undefined,
  handlers: {
    attached: (live: Extract<SocketProbe, { state: "alive" }>) => T
    gone: () => T
    failed: (reason: string) => T
    launch: () => LaunchContinue
  },
): LaunchRouteResult<T> {
  const decision = decideAfterProbe(probe, intent)
  if (decision.action === "attached") {
    return { stop: true, value: handlers.attached(decision.probe) }
  }
  if (decision.action === "gone") return { stop: true, value: handlers.gone() }
  if (decision.action === "failed") return { stop: true, value: handlers.failed(decision.reason) }
  return handlers.launch()
}

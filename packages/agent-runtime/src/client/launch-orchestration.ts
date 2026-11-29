import { decideAfterProbe } from "./launch-decision.js"

export type LaunchStopResult<T> = { stop: true; value: T }
export type LaunchContinue = { stop: false }

export type LaunchRouteResult<T> = LaunchStopResult<T> | LaunchContinue

/**
 * Shared probe → decision routing for local ownership paths.
 * Callers handle attach validation, env size, and start in the launch branch.
 */
type AliveProbe<P> = Extract<P, { state: "alive" }>

export function routeLaunchAfterProbe<
  Probe extends Parameters<typeof decideAfterProbe>[0],
  T,
>(
  probe: Probe,
  intent: "attachOnly" | undefined,
  handlers: {
    attached: (live: AliveProbe<Probe>) => T
    gone: () => T
    failed: (reason: string) => T
    launch: () => LaunchContinue
  },
): LaunchRouteResult<T> {
  const decision = decideAfterProbe<AliveProbe<Probe>>(probe, intent)
  if (decision.action === "attached") {
    return { stop: true, value: handlers.attached(decision.probe) }
  }
  if (decision.action === "gone") return { stop: true, value: handlers.gone() }
  if (decision.action === "failed") return { stop: true, value: handlers.failed(decision.reason) }
  return handlers.launch()
}

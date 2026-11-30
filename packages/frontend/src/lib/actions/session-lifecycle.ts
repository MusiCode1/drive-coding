import { onNavigate } from "$app/navigation"
import type { AgentSession } from "$lib/view-models/agent-session.svelte"
import { bindSessionScope } from "./session-scope"
import { onSessionRouteChange } from "./session-scope-nav"

export function bindSessionLifecycle(deps: {
  session: AgentSession
  speaker: { stop(): void }
  orderAlloc: { clear(): void }
  presencePoller: { onSseReconnected(): void; stop(): void }
}): () => void {
  const { session, speaker, orderAlloc, presencePoller } = deps
  const unbindPageHide = session.bindConnectionRelease()
  session.setSseReconnectedListener(() => presencePoller.onSseReconnected())
  const unbindScope = bindSessionScope({ session, speaker, orderAlloc })
  const unbindPresence = session.onSessionEnd((reason) => {
    if (
      reason === "navigate" ||
      reason === "leave-running" ||
      reason === "detach" ||
      reason === "delete"
    ) {
      presencePoller.stop()
    }
  })
  onNavigate((nav) => {
    onSessionRouteChange(nav.from?.url.pathname ?? "", nav.to?.url.pathname, session)
  })
  return () => {
    unbindScope()
    unbindPresence()
    unbindPageHide()
    session.setSseReconnectedListener(null)
  }
}

import type { AgentPublic } from "@drive-coding/core"
import { goto } from "$app/navigation"
import { connectAgent } from "$lib/actions/connect-agent"
import { reconnectAgent } from "$lib/actions/reconnect-agent"
import type { RecentProject } from "$lib/adapters/recent-projects"
import { sessionPathWithTransport } from "$lib/session/session-url"
import { resolveCliKind } from "$lib/util/resolve-cli-kind"
import type { AgentSession } from "$lib/view-models/agent-session.svelte"
import type { CliAvailability } from "$lib/view-models/cli-availability.svelte"
import type { Settings } from "$lib/view-models/settings.svelte"

export async function connectPageReconnect(
  agent: AgentPublic,
  session: AgentSession,
  settings: Settings,
): Promise<void> {
  const outcome = await reconnectAgent({ agent, session, settings })
  if (outcome !== "navigated") return
  await goto(sessionPathWithTransport(agent.cliKind, session.sessionId, session.sessionTransport))
}

export async function connectPageRecentProject(
  project: RecentProject,
  cliAvailability: CliAvailability,
  session: AgentSession,
  settings: Settings,
  setSelection: (cliKind: string, cwd: string) => void,
): Promise<void> {
  const resolvedKind = resolveCliKind(
    project.kind,
    cliAvailability.registry,
    cliAvailability.available,
  )
  setSelection(resolvedKind, project.cwd)
  await connectAgent({ cliKind: resolvedKind, cwd: project.cwd, session, settings })
}

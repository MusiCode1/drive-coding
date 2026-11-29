import type { AgentPublic } from "@drive-coding/core"
import { goto } from "$app/navigation"
import { env } from "$env/dynamic/public"
import { readSessionTransport } from "$lib/session/session-transport-read"
import { sessionPath } from "$lib/session/session-url"
import { connectAgent } from "$lib/actions/connect-agent"
import { reconnectAgent } from "$lib/actions/reconnect-agent"
import type { RecentProject } from "$lib/adapters/recent-projects"
import type { AgentSession } from "$lib/view-models/agent-session.svelte"
import type { Settings } from "$lib/view-models/settings.svelte"
import type { CliAvailability } from "$lib/view-models/cli-availability.svelte"
import { resolveCliKind } from "$lib/util/resolve-cli-kind"

export async function connectPageReconnect(
  agent: AgentPublic,
  session: AgentSession,
  settings: Settings,
): Promise<void> {
  const outcome = await reconnectAgent({ agent, session, settings })
  if (outcome !== "navigated") return
  const http =
    readSessionTransport({
      env: env.PUBLIC_SESSION_TRANSPORT,
      stored: settings.sessionTransport,
    }) === "http"
  await goto(
    agent.acpSessionId
      ? http
        ? `${sessionPath(agent.cliKind, agent.acpSessionId)}?sessionTransport=http`
        : sessionPath(agent.cliKind, agent.acpSessionId)
      : http
        ? "/chat?sessionTransport=http"
        : "/chat",
  )
}

export async function connectPageRecentProject(
  project: RecentProject,
  cliAvailability: CliAvailability,
  session: AgentSession,
  settings: Settings,
  setCliKind: (k: string) => void,
  setCwd: (c: string) => void,
): Promise<void> {
  const resolvedKind = resolveCliKind(
    project.kind,
    cliAvailability.registry,
    cliAvailability.available,
  )
  setCliKind(resolvedKind)
  setCwd(project.cwd)
  await connectAgent({ cliKind: resolvedKind, cwd: project.cwd, session, settings })
}
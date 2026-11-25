import { formatListConfigSnapshot } from "@drive-coding/core/voice/live-config"
import { formatMemoryForPrompt, type MemoryItem } from "@drive-coding/core/voice/live-memory"
import { formatConfigSeedProse } from "@drive-coding/core/voice/live-prompt"
import { buildLiveSeed } from "@drive-coding/core/voice/live-seed"
import {
  LIVE_SEED_LABELS,
  mapBubblesToLiveSeed,
  mapSessionTurnState,
} from "$lib/util/live-seed-from-session"
import type { LiveSessionEngine } from "../engines/live-session"
import type { AgentSession } from "./agent-session.svelte"
import { buildListConfigInput, type LiveListConfigDeps } from "./live-list-config"

/** Restore silent chat history, memory, and settings on a fresh Live connection. */
export function injectSeedAndMemory(deps: {
  session: Pick<AgentSession, "bubbles" | "pendingPermission" | "turnState" | "lastUserMessage">
  alwaysMemory: readonly MemoryItem[]
  sessionMemory: readonly MemoryItem[]
  getConfigDeps: () => LiveListConfigDeps
  sendContext: LiveSessionEngine["sendContext"]
}): void {
  const bubbles = mapBubblesToLiveSeed(deps.session.bubbles ?? [])
  const pending = deps.session.pendingPermission
  const toolCall = pending?.params.toolCall
  const seed = buildLiveSeed(
    {
      bubbles,
      turnState: mapSessionTurnState(deps.session.turnState, pending != null),
      pendingPermission: pending
        ? {
            toolName:
              (toolCall && "title" in toolCall && typeof toolCall.title === "string"
                ? toolCall.title
                : undefined) ||
              (toolCall && "name" in toolCall && typeof toolCall.name === "string"
                ? toolCall.name
                : undefined) ||
              (toolCall && "kind" in toolCall && typeof toolCall.kind === "string"
                ? toolCall.kind
                : undefined) ||
              "tool",
          }
        : null,
      lastUserMessage: deps.session.lastUserMessage || null,
    },
    LIVE_SEED_LABELS,
  )
  for (const turn of seed.turns) {
    deps.sendContext(turn.text, "silent")
  }

  const combined = [...deps.alwaysMemory, ...deps.sessionMemory]
  const mem = formatMemoryForPrompt(combined)
  if (mem.length > 0) {
    deps.sendContext(`Secretary memory:\n${mem}`, "silent")
  }

  const configSnap = formatListConfigSnapshot(buildListConfigInput(deps.getConfigDeps()))
  deps.sendContext(formatConfigSeedProse(configSnap), "silent")
}

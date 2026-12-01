import { formatListConfigSnapshot } from "@drive-coding/core/voice/live-config"
import { formatMemoryForPrompt, type MemoryItem } from "@drive-coding/core/voice/live-memory"
import { formatConfigSeedProse } from "@drive-coding/core/voice/live-prompt"
import { buildLiveSeed } from "@drive-coding/core/voice/live-seed"
import {
  LIVE_SEED_LABELS,
  mapBubblesToLiveSeed,
  mapSessionTurnState,
} from "$lib/util/live-seed-from-session"
import { buildListConfigInput, type LiveListConfigDeps } from "./live-list-config"

/** Send the silent chat seed and memory layers when a Live session opens. */
export function sendLiveStartupContext(
  deps: LiveListConfigDeps,
  memory: MemoryItem[],
  sendContext: (text: string, channel: "silent") => void,
): void {
  const { session } = deps
  const bubbles = mapBubblesToLiveSeed(session.bubbles ?? [])
  const pending = session.pendingPermission
  const toolCall = pending?.params.toolCall
  const seed = buildLiveSeed(
    {
      bubbles,
      turnState: mapSessionTurnState(session.turnState, pending != null),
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
      lastUserMessage: session.lastUserMessage || null,
    },
    LIVE_SEED_LABELS,
  )
  for (const turn of seed.turns) {
    sendContext(turn.text, "silent")
  }

  const mem = formatMemoryForPrompt(memory)
  if (mem.length > 0) {
    sendContext(`Secretary memory:\n${mem}`, "silent")
  }

  const configSnap = formatListConfigSnapshot(buildListConfigInput(deps))
  sendContext(formatConfigSeedProse(configSnap), "silent")
}

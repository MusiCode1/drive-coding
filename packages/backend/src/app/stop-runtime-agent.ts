import { stopAgentUnit } from "@drive-coding/agent-runtime/client"
import { isSplitAgentDeployment } from "../split-child-url.js"

export async function closeAndStopRuntimeAgent(
  connections: { close(agentId: string): Promise<void> },
  agentId: string,
): Promise<void> {
  await connections.close(agentId)
  const stopped = await stopAgentUnit(agentId)
  if (isSplitAgentDeployment() && !stopped) {
    throw new Error("split deployment: failed to stop agent unit")
  }
}

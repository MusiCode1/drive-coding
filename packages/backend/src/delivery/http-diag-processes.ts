import type { AgentRegistry } from "@drive-coding/core"
import { DiagProcessesResponse } from "@drive-coding/core"
import { type } from "arktype"
import type { Hono } from "hono"
import { getProcessDiag } from "./process-diag-collector.js"

export function registerDiagProcessesHttp(
  app: Hono,
  deps: {
    registry: AgentRegistry
    connectionRegistry: {
      getRuntimeInfo(id: string): { pid: number | null } | null
    }
    env: NodeJS.ProcessEnv
  },
): void {
  app.get("/api/diag/processes", async (c) => {
    c.header("Cache-Control", "no-store")
    const body = await getProcessDiag({
      registry: deps.registry,
      getRuntimeInfo: (id) => deps.connectionRegistry.getRuntimeInfo(id),
      env: deps.env,
    })
    const validated = DiagProcessesResponse(body)
    if (validated instanceof type.errors) {
      return c.json({ error: "invalid process diag snapshot" }, 500)
    }
    return c.json(validated)
  })
}

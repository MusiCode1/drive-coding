import { DiagProcessesResponse } from "@drive-coding/core"
import { type } from "arktype"
import type { Hono } from "hono"
import { getProcessDiag } from "./process-diag-collector.js"

export function registerDiagProcessesHttp(
  app: Hono,
  deps: {
    connectionRegistry: { list(): string[] }
    env: NodeJS.ProcessEnv
  },
): void {
  app.get("/api/diag/processes", async (c) => {
    c.header("Cache-Control", "no-store")
    const body = await getProcessDiag({
      listAgentIds: () => deps.connectionRegistry.list(),
      env: deps.env,
    })
    const validated = DiagProcessesResponse(body)
    if (validated instanceof type.errors) {
      return c.json({ error: "invalid process diag snapshot" }, 500)
    }
    return c.json(validated)
  })
}

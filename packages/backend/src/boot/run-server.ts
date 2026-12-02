import { createServer as httpsCreateServer } from "node:https"
import { restorePersistedAgents } from "@drive-coding/agent-runtime/client"
import { configDefault } from "@drive-coding/core/config/specs"
import { createLogger } from "@drive-coding/core/log"
import { type ServerType, serve } from "@hono/node-server"
import { resolveAppVersion } from "../app-version.js"
import { preferPathClaudeExecutable } from "../config/prefer-path-cli.js"
import { removeInstance, setSelfBaseUrl, writeInstance } from "../instances.js"
import { getStateDir } from "../paths.js"
import { resolveTls } from "../tls.js"
import { buildApp } from "./app.js"
import { createAppWithCors } from "./create-app.js"
import { createDeps } from "./deps.js"
import { prepareBoot } from "./prepare-boot.js"
import { registerShutdownHandlers } from "./shutdown.js"
import { createWsStack } from "./ws.js"

const log = createLogger("backend.server")

export async function startBackendServer(): Promise<void> {
  const { config, bootDeadlineAt } = await prepareBoot()

  preferPathClaudeExecutable()

  const app = createAppWithCors(config)

  const { deps, disposables } = await createDeps(config, process.env, app, { bootDeadlineAt })

  const ws = createWsStack()

  await Promise.all([
    buildApp(app, config, deps, { broadcastConfigChanged: ws.broadcastConfigChanged }),
    restorePersistedAgents({
      registry: deps.registry,
      connections: deps.connectionRegistry,
      acpSessionIds: deps.acpSessionIdCache,
      stateDirFallback: getStateDir,
    }),
  ])
  ws.wireRoutes(app, deps)

  const port = config.port ?? configDefault("port")
  const hostname = config.host ?? configDefault("host")

  const tls = resolveTls(process.env)
  const httpServer: ServerType = tls
    ? serve({
        fetch: app.fetch,
        hostname,
        port,
        createServer: httpsCreateServer,
        serverOptions: tls,
      })
    : serve({ fetch: app.fetch, hostname, port })

  ws.attachUpgradeHandler(httpServer)

  log.info({ hostname, port }, "listening")

  const bound = httpServer.address()
  const boundPort = typeof bound === "object" && bound !== null ? bound.port : port
  const instanceRecord = {
    port: boundPort,
    host: hostname,
    pid: process.pid,
    version: resolveAppVersion(),
    cwd: process.cwd(),
    https: Boolean(tls),
    startedAt: Date.now(),
  }
  writeInstance(instanceRecord, deps.env)
  setSelfBaseUrl(instanceRecord)

  registerShutdownHandlers(
    (sig) => ({
      sig,
      disposables,
      echoWss: ws.echoWss,
      sessionWss: ws.sessionWss,
      stopWs: ws.stop,
      httpServer,
      boundPort,
      removeInstance: (p) => removeInstance(p, deps.env),
    }),
    boundPort,
    (p) => removeInstance(p, deps.env),
  )
}

/**
 * boot/app.ts — HTTP route registration + static FE (C3 pure extraction).
 */

import type { DriveCodingConfig } from "@drive-coding/core/config/schema"
import { createLogger } from "@drive-coding/core/log"
import { onConfigChange } from "@drive-coding/provider/config"
import { serveStatic } from "@hono/node-server/serve-static"
import type { Hono } from "hono"
import { agentDocFiles } from "../agent-docs-runtime.js"
import { checkNotifyOnDoneScope } from "../scope-write.js"
import { isBinary } from "../binary.js"
import { applyReloadEffects, reloadRuntimeConfig } from "../config/runtime-config.js"
import { bootAgentEvents } from "../delivery/agent-events-boot.js"
import { registerHttp } from "../delivery/http.js"
import { registerAgentPromptHttp } from "../delivery/http-agent-prompt.js"
import { registerAgentsHttp } from "../delivery/http-agents.js"
import { registerCliAvailabilityHttp } from "../delivery/http-cli-availability.js"
import { registerCliLogoHttp } from "../delivery/http-cli-logo.js"
import { registerCliUsageHttp } from "../delivery/http-cli-usage.js"
import { registerClientLogHttp } from "../delivery/http-client-log.js"
import { registerDiagProcessesHttp } from "../delivery/http-diag-processes.js"
import { registerDocsHttp } from "../delivery/http-docs.js"
import { registerFsFileHttp } from "../delivery/http-fs-file.js"
import { registerHealthHttp } from "../delivery/http-health.js"
import {
  registerFsBrowseHttp,
  registerProjectsHttp,
  registerRecordingsHttp,
  registerRecordingsPostHttp,
} from "../delivery/http-history.js"
import { registerLiveTokenHttp } from "../delivery/http-live-token.js"
import { registerMcpHttp } from "../delivery/http-mcp.js"
import { registerHttpOptions } from "../delivery/http-options.js"
import { registerProxyHttp } from "../delivery/http-proxy.js"
import { registerReloadConfigHttp } from "../delivery/http-reload-config.js"
import { registerHttpScopePolicy } from "../delivery/http-scope-policy.js"
import { registerSessionLookupHttp } from "../delivery/http-session-lookup.js"
import { registerTokenUsageHttp } from "../delivery/http-token-usage.js"
import { registerTtsCapabilitiesHttp } from "../delivery/http-tts-capabilities.js"
import { registerUsageHttp } from "../delivery/http-usage.js"
import { ensureStateSubdir, getStateDir } from "../paths.js"
import { resolveSplitFileContext } from "../project-files/split-context.js"
import type { BootDeps } from "./deps.js"

const log = createLogger("backend.server")

export async function buildApp(
  app: Hono,
  config: DriveCodingConfig,
  deps: BootDeps,
  opts: { broadcastConfigChanged: (changed?: string[]) => void },
): Promise<void> {
  const {
    registry,
    connectionRegistry,
    recordingsStore,
    sessionHistoryStore,
    agentSessionRegistry,
    agentEventBus,
    orchestrator,
    usageStore,
    tokenUsageStore,
    memoryGuard,
  } = deps

  const { orchestrator: orchestratorWithEvents } = bootAgentEvents(app, {
    registry,
    orchestrator,
    eventBus: agentEventBus,
    agentSessionRegistry,
  })

  const { env } = deps
  const urlConfig = config

  registerHttp(app)
  const splitFile = resolveSplitFileContext(env, getStateDir())
  registerHttpOptions(app, { env })
  registerHttpScopePolicy(app, { registry })
  registerTtsCapabilitiesHttp(app, env)
  registerLiveTokenHttp(app, env)
  registerClientLogHttp(app)
  registerAgentsHttp(app, {
    registry,
    orchestrator: orchestratorWithEvents,
    sessionHistoryStore,
    checkNotifyOnDone: (token, subscriberAgentId) =>
      checkNotifyOnDoneScope(token, subscriberAgentId, {
        registry,
        sessionRegistry: agentSessionRegistry,
      }),
    bridgeManager: connectionRegistry,
    env,
  })
  registerMcpHttp(app, {
    registry,
    orchestrator: orchestratorWithEvents,
    agentSessionRegistry,
    env,
    urlConfig,
    eventBus: agentEventBus,
    memoryGuard,
  })
  registerAgentPromptHttp(app, { registry, urlConfig })
  registerDocsHttp(app)
  agentDocFiles()
  registerHealthHttp(app, { registry, connectionRegistry })
  registerDiagProcessesHttp(app, { connectionRegistry, env })
  registerProjectsHttp(app, { sessionHistoryStore })
  registerRecordingsHttp(app, { recordingsStore })
  registerRecordingsPostHttp(app, { recordingsStore })
  registerFsBrowseHttp(app, {
    allowedBase: config.fsBrowseBase ?? env.FS_BROWSE_ALLOWED_BASE,
    splitFile,
  })
  registerFsFileHttp(app, { allowedBase: env.FS_FILE_ALLOWED_BASE, splitFile })

  registerProxyHttp(app, {
    cacheBaseDir: ensureStateSubdir("cache", "proxy"),
    usageStore,
    memoryGuard,
    env,
  })

  registerUsageHttp(app, { usageStore })
  registerTokenUsageHttp(app, { tokenUsageStore })
  registerSessionLookupHttp(app, { sessionHistoryStore })
  registerCliUsageHttp(app, { sessionHistoryStore })
  registerCliAvailabilityHttp(app, env)

  // Extended: the same event also re-resolves config.jsonc + secrets.json and
  // applies the values that are safe to change while the process is running.
  onConfigChange(() => {
    const outcome = reloadRuntimeConfig()
    applyReloadEffects(outcome)
    for (const w of outcome.warnings) log.warn({ warning: w }, "config reload warning")
    if (outcome.requiresRestart.length > 0) {
      // Loud on purpose: the value changed in the file but the process still
      // runs with the old one. Silence here is exactly how a config change
      // appears to work and doesn't.
      log.warn(
        { keys: outcome.requiresRestart },
        "config changed but these are fixed at boot — restart required to apply",
      )
    }
    if (outcome.applied.length > 0) log.info({ keys: outcome.applied }, "config reloaded")
    opts.broadcastConfigChanged(outcome.applied)
  })
  registerReloadConfigHttp(app)
  registerCliLogoHttp(app, env)

  const feStaticDir = config.feStaticDir
  if (isBinary() && !feStaticDir) {
    const { FE } = await import("../fe-manifest.gen.js")
    const indexPath: string | undefined = FE["/index.html"]
    app.use("/*", async (c, next) => {
      const p: string | undefined = FE[c.req.path]
      if (p) return new Response(Bun.file(p))
      return next()
    })
    if (indexPath) {
      app.get("/*", () => new Response(Bun.file(indexPath)))
    }
    log.info({}, "serving embedded FE from binary manifest")
  } else if (feStaticDir) {
    app.use(
      "/*",
      serveStatic({
        root: feStaticDir,
        onFound: (_path, c) => {
          const reqPath = c.req.path
          if (reqPath.startsWith("/api") || reqPath.startsWith("/proxy")) return
          if (reqPath.startsWith("/_app/immutable/")) {
            c.header("Cache-Control", "public, max-age=31536000, immutable")
          } else {
            c.header("Cache-Control", "no-cache")
          }
        },
      }),
    )
    app.get(
      "/*",
      serveStatic({
        path: `${feStaticDir}/index.html`,
        onFound: (_path, c) => {
          c.header("Cache-Control", "no-cache")
        },
      }),
    )
    log.info({ feStaticDir }, "serving static FE")
  }
}

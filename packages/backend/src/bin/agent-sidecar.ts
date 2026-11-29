#!/usr/bin/env bun

/**
 * Contract entry for `AGENT_SIDECAR_ENTRY` / dc-release-exec — forwards to agent-runtime.
 */

import { parseSidecarArgs, runSidecar } from "@drive-coding/agent-runtime/host"
import { consumeSidecarAgentEnv } from "@drive-coding/agent-runtime/sidecar-agent-env"
import { createLogger, initLogger, parseEnvConfig } from "@drive-coding/core/log"

const agentEnv = import.meta.main ? consumeSidecarAgentEnv(process.env) : undefined

initLogger(parseEnvConfig())
const log = createLogger("sidecar")

if (import.meta.main) {
  runSidecar({ ...parseSidecarArgs(process.argv.slice(2)), agentEnv }).catch((err: unknown) => {
    log.error({ err }, "sidecar failed to start")
    process.exit(1)
  })
}

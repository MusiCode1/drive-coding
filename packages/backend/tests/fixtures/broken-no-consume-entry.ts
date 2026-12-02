#!/usr/bin/env bun
import { parseSidecarArgs, runSidecar } from "@drive-coding/agent-runtime/host"
/**
 * Negative-control entry: runs the real sidecar host but never decodes DC_SIDECAR_AGENT_ENV.
 */
import { createLogger, initLogger, parseEnvConfig } from "@drive-coding/core/log"

initLogger(parseEnvConfig())
const log = createLogger("sidecar")

if (import.meta.main) {
  runSidecar({ ...parseSidecarArgs(process.argv.slice(2)) }).catch((err: unknown) => {
    log.error({ err }, "sidecar failed to start")
    process.exit(1)
  })
}

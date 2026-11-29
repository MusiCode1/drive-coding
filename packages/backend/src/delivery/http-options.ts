import * as os from "node:os"
import { launchRootsFromEnv } from "@drive-coding/project-files/launch-roots"
import type { Hono } from "hono"
import { isSplitFileDeployment } from "../project-files/split-context.js"

/** Home directory for FE cwd defaults — os.homedir() only (boot-layer C5). */
export function getHomeDir(): string {
  return os.homedir()
}

export type OptionsPayload = {
  homeDir: string
  projectRoots?: string[]
}

/**
 * GET /api/options — { homeDir }; in split deployment also `projectRoots` (config order).
 */
export function registerHttpOptions(app: Hono, opts?: { env?: NodeJS.ProcessEnv }): void {
  app.get("/api/options", (c) => {
    const body: OptionsPayload = { homeDir: getHomeDir() }
    const env = opts?.env
    if (env !== undefined && isSplitFileDeployment(env)) {
      const roots = launchRootsFromEnv(env)
      if (roots.length > 0) body.projectRoots = [...roots]
    }
    return c.json(body)
  })
}

import { join } from "node:path"
import {
  launchRootsFromEnv,
  validateSplitProjectRoots,
} from "@drive-coding/project-files/launch-roots"

export type SplitFileContext = {
  projectRoots: readonly string[]
  beServeRoots: readonly string[]
  filesSocket: string
}

export function isSplitFileDeployment(env: NodeJS.ProcessEnv): boolean {
  const socket = env.AGENT_LAUNCHER_SOCKET
  return socket !== undefined && socket !== ""
}

export function resolveSplitFileContext(
  env: NodeJS.ProcessEnv,
  stateDir: string,
): SplitFileContext | undefined {
  if (!isSplitFileDeployment(env)) return undefined
  const configErr = validateSplitProjectRoots(env, stateDir)
  if (configErr !== undefined) {
    throw new Error(`split file configuration: ${configErr}`)
  }
  const filesSocket = env.DC_FILES_SOCKET
  if (filesSocket === undefined || filesSocket === "") {
    throw new Error("split file configuration: DC_FILES_SOCKET is required")
  }
  const projectRoots = launchRootsFromEnv(env)
  return {
    projectRoots,
    beServeRoots: [
      join(stateDir, "recordings"),
      join(stateDir, "cache", "proxy"),
    ] as const,
    filesSocket,
  }
}
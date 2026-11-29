import { resolve } from "node:path"
import { isPathUnderRoot } from "./path.js"

export type SplitRoute = "project" | "be-local" | "forbidden"

/** Classify before BE realpath — segment boundaries only. */
export function classifySplitPath(
  rawPath: string,
  projectRoots: readonly string[],
  beServeRoots: readonly string[],
): SplitRoute {
  const normalized = resolve(rawPath)
  if (projectRoots.some((root) => isPathUnderRoot(root, normalized))) {
    return "project"
  }
  if (beServeRoots.some((root) => isPathUnderRoot(root, normalized))) {
    return "be-local"
  }
  return "forbidden"
}
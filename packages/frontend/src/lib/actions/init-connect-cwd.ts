/**
 * init-connect-cwd.ts — אכלוס cwd במסך החיבור מ-GET /api/options (+ projectRoots במצב מפוצל).
 */

import type { ServerOptions } from "$lib/adapters/options"
import { fetchServerOptions } from "$lib/adapters/options"
import { pickDefaultCwd } from "$lib/util/project-root-cwd"

export type InitConnectCwdResult = {
  opts: ServerOptions
  pick: ReturnType<typeof pickDefaultCwd>
}

export async function loadConnectCwdDefaults(lastCwd: string): Promise<InitConnectCwdResult> {
  const opts = await fetchServerOptions()
  const pick = pickDefaultCwd(opts, lastCwd)
  return { opts, pick }
}
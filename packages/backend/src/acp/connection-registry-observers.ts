import { createLogger } from "@drive-coding/core/log"
import { decodeWireLine, type ProviderConnection } from "@drive-coding/provider/connection"
import type { BridgeCrashInfo } from "@drive-coding/provider/spawn"
import type { WireSession } from "../delivery/wire-recorder.js"

const wireLog = createLogger("backend.acp.wire")

export function observeConnection(
  conn: ProviderConnection,
  agentId: string,
  rec: WireSession,
  crashListeners: Set<(agentId: string, info: BridgeCrashInfo) => void>,
  cleanup: (agentId: string) => void,
): (() => void)[] {
  const unsubFrame = conn.onFrame((frame) => {
    try {
      const s = decodeWireLine(frame.raw)
      const type =
        s.sessionUpdate ?? s.method ?? s.responseKind ?? (s.unparsed ? "unparsed" : "unknown")
      wireLog.debug({ agentId, dir: frame.dir, type, id: s.id }, "wire")
      if (!s.unparsed) wireLog.trace({ agentId, dir: frame.dir, frame: s.parsed }, "wire-full")
    } catch {
      /* silent */
    }
    rec.record(frame.dir, frame.raw)
  })
  const unsubCrash = conn.onCrash((info) => {
    for (const cb of crashListeners) {
      try {
        cb(agentId, info)
      } catch {
        /* ignore */
      }
    }
    cleanup(agentId)
  })
  return [unsubFrame, unsubCrash]
}

/**
 * connection-registry.ts — BE registry of live ProviderConnections (CUT-3b-ii).
 *
 * Replaces createBridgeManager singleton. Manages a Map<agentId, ConnEntry>
 * where each entry holds a ProviderConnection + connection-set (UI concern,
 * BE-side) + WireRecorder session.
 *
 * slice connection-set C0: single-owner model replaced by a per-viewer
 * connection set (`viewers: Map<viewerId, row>`). `attached` derives
 * from set size; `via` derives from row transports (ws wins over http).
 */

import { createLogger } from "@drive-coding/core/log"
import { decodeWireLine, type ProviderConnection } from "@drive-coding/provider/connection"
import type { SpawnBridgeInput } from "@drive-coding/provider/spawn"
import { httpCacheInvalidateAll } from "../delivery/http-cache.js"
import type { WireRecorder, WireSession } from "../delivery/wire-recorder.js"
import type { SidecarConnectOpts } from "./connect-via-sidecar.js"
import {
  connCharterAtConnect,
  consumeConnCharter,
  getConnCharter,
} from "./connection-registry-charter.js"
import { deriveLastSeenAt, deriveVia, syncAttached } from "./connection-registry-rows.js"
import { openProviderConnection } from "./open-connection.js"

const wireLog = createLogger("backend.acp.wire")

export type ViewerVia = "ws" | "http"

export type ViewerRegistration = {
  via: ViewerVia
  lastSeenAt: number
  stream?: ReadableStream<unknown>
  stop?: () => void
}

type ConnEntry = {
  acpConnection: ProviderConnection
  viewers: Map<string, ViewerRegistration>
  attached: boolean
  ownershipEpoch: number
  rec: WireSession
  unsubs: Array<() => void>
  cwd: string
  cliKind: string
  /** slice agent-charter C2: project charter for first-prompt prepend. */
  charter?: string
}

export type ConnectionRegistry = {
  connect(
    agentId: string,
    cliKind: SpawnBridgeInput["cliKind"],
    opts: SidecarConnectOpts,
  ): Promise<ProviderConnection>

  get(agentId: string): ProviderConnection | undefined
  getCwd(agentId: string): string | undefined
  getCharter(agentId: string): string | undefined
  consumeCharter(agentId: string): string | undefined
  getCliKind(agentId: string): string | undefined
  list(): string[]

  attachViewer(
    agentId: string,
    viewerId: string,
    via: ViewerVia,
    stream?: ReadableStream<unknown>,
    stop?: () => void,
  ): void
  detachViewer(agentId: string, viewerId: string, opts?: { onlyIfStream?: unknown }): void
  touchViewer(agentId: string, viewerId: string): void
  clearViewers(agentId: string): void
  getViewerCount(agentId: string): number

  isAttached(agentId: string): boolean
  getEpoch(agentId: string): number

  getRuntimeInfo(agentId: string): {
    pid: number | null
    attached: boolean
    busy: boolean
    lastMessageAt: number | null
    lastSeenAt: number | null
    via: ViewerVia | null
  } | null

  getLastSeenAt(agentId: string): number | null
  listHttpViewers(
    agentId: string,
  ): Array<{ viewerId: string; lastSeenAt: number; stream?: ReadableStream<unknown> }>
  listViewerRows(
    agentId: string,
  ): Array<{ viewerId: string; lastSeenAt: number; stream?: ReadableStream<unknown> }>

  close(agentId: string): Promise<void>
  onCrash(
    cb: (agentId: string, info: import("@drive-coding/provider/spawn").BridgeCrashInfo) => void,
  ): () => void
}

export function createConnectionRegistry(opts?: {
  wireRecorder?: WireRecorder
}): ConnectionRegistry {
  const wireRecorder = opts?.wireRecorder
  const map = new Map<string, ConnEntry>()
  const crashListeners = new Set<
    (agentId: string, info: import("@drive-coding/provider/spawn").BridgeCrashInfo) => void
  >()
  const pending = new Map<string, { cancelled: boolean }>()

  function cleanup(agentId: string): void {
    const entry = map.get(agentId)
    if (!entry) return
    for (const unsub of entry.unsubs) {
      try {
        unsub()
      } catch {
        /* ignore */
      }
    }
    entry.rec.close()
    map.delete(agentId)
  }

  return {
    async connect(agentId, cliKind, connectOpts) {
      if (map.has(agentId)) {
        throw new Error(`connection-registry: agentId already live: ${agentId}`)
      }
      if (pending.has(agentId)) {
        throw new Error(`connection-registry: agentId already connecting: ${agentId}`)
      }
      const token = { cancelled: false }
      pending.set(agentId, token)

      try {
        const rec = wireRecorder?.open(agentId) ?? { record() {}, close() {} }

        const conn = await openProviderConnection(agentId, cliKind, connectOpts)

        if (token.cancelled) {
          rec.close()
          await conn.close().catch(() => {})
          throw new Error(`connection-registry: connect cancelled by concurrent close: ${agentId}`)
        }

        const unsubFrame = conn.onFrame((frame) => {
          try {
            const s = decodeWireLine(frame.raw)
            const type =
              s.sessionUpdate ?? s.method ?? s.responseKind ?? (s.unparsed ? "unparsed" : "unknown")
            wireLog.debug({ agentId, dir: frame.dir, type, id: s.id }, "wire")
            if (!s.unparsed)
              wireLog.trace({ agentId, dir: frame.dir, frame: s.parsed }, "wire-full")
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
        map.set(agentId, {
          acpConnection: conn,
          viewers: new Map(),
          attached: false,
          ownershipEpoch: 0,
          rec,
          unsubs: [unsubFrame, unsubCrash],
          cwd: connectOpts.cwd,
          cliKind,
          ...connCharterAtConnect(conn, connectOpts.systemPrompt),
        })
        return conn
      } finally {
        pending.delete(agentId)
      }
    },

    get(agentId) {
      return map.get(agentId)?.acpConnection
    },

    getCwd(agentId) {
      return map.get(agentId)?.cwd
    },

    getCharter(agentId) {
      return getConnCharter(map.get(agentId))
    },

    consumeCharter(agentId) {
      return consumeConnCharter(map.get(agentId))
    },

    getCliKind(agentId) {
      return map.get(agentId)?.cliKind
    },

    list() {
      return [...map.keys()]
    },

    attachViewer(agentId, viewerId, via, stream, stop) {
      const e = map.get(agentId)
      if (!e) return

      const hadViewer = e.viewers.size > 0
      const existing = e.viewers.get(viewerId)
      e.viewers.set(viewerId, {
        via,
        lastSeenAt: Date.now(),
        stream: stream ?? existing?.stream,
        stop: stream === undefined ? existing?.stop : stop,
      })
      if (!hadViewer) e.ownershipEpoch++
      syncAttached(e)
      httpCacheInvalidateAll()
      if (stream !== undefined && existing?.stream !== stream) existing?.stop?.()
    },

    detachViewer(agentId, viewerId, opts) {
      const e = map.get(agentId)
      const row = e?.viewers.get(viewerId)
      if (!e || !row || (opts?.onlyIfStream !== undefined && row.stream !== opts.onlyIfStream)) {
        return
      }
      e.viewers.delete(viewerId)
      syncAttached(e)
      httpCacheInvalidateAll()
      row.stop?.()
    },

    touchViewer(agentId, viewerId) {
      const e = map.get(agentId)
      if (!e) return
      const row = e.viewers.get(viewerId)
      if (!row) return
      row.lastSeenAt = Date.now()
    },

    clearViewers(agentId) {
      const e = map.get(agentId)
      if (!e) return
      e.viewers.clear()
      syncAttached(e)
      httpCacheInvalidateAll()
    },

    getViewerCount(agentId) {
      return map.get(agentId)?.viewers.size ?? 0
    },

    isAttached(agentId) {
      return map.get(agentId)?.attached ?? false
    },

    getEpoch(agentId) {
      return map.get(agentId)?.ownershipEpoch ?? 0
    },

    getLastSeenAt(agentId) {
      const e = map.get(agentId)
      if (!e) return null
      return deriveLastSeenAt(e)
    },

    listHttpViewers(agentId) {
      const e = map.get(agentId)
      if (!e) return []
      const out: Array<{
        viewerId: string
        lastSeenAt: number
        stream?: ReadableStream<unknown>
      }> = []
      for (const [viewerId, row] of e.viewers) {
        if (row.via === "http")
          out.push({ viewerId, lastSeenAt: row.lastSeenAt, stream: row.stream })
      }
      return out
    },

    listViewerRows(agentId) {
      return [...(map.get(agentId)?.viewers ?? [])].map(([viewerId, { lastSeenAt, stream }]) => ({
        viewerId,
        lastSeenAt,
        stream,
      }))
    },

    getRuntimeInfo(agentId) {
      const e = map.get(agentId)
      if (!e) return null
      return {
        pid: e.acpConnection.pid,
        attached: e.attached,
        busy: e.acpConnection.turn.isBusy(),
        lastMessageAt: e.acpConnection.turn.lastActivityAt(),
        lastSeenAt: deriveLastSeenAt(e),
        via: deriveVia(e),
      }
    },

    async close(agentId) {
      const pend = pending.get(agentId)
      if (pend) pend.cancelled = true
      const e = map.get(agentId)
      if (!e) return
      cleanup(agentId)
      try {
        await e.acpConnection.close()
      } catch {
        /* child may already be dead */
      }
    },

    onCrash(cb) {
      crashListeners.add(cb)
      return () => {
        crashListeners.delete(cb)
      }
    },
  }
}

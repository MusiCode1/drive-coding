import {
  VIEWER_ID_HEADER,
  type ViewerTarget,
  WS_AGENT_PATH_PREFIX,
} from "@drive-coding/core/session"
import { detachViewer } from "$lib/adapters/agents-api"
import { beUrl } from "$lib/util/be-url.js"
import { safeUUID } from "$lib/util/uuid"
import { RemoteSessionView, type RemoteViewOptions } from "./remote-session-view.js"
import type { SessionTransport } from "./session-transport.js"
import { createHttpHistoryPipe } from "./wire/http-history-pipe"
import { createHttpRpcPipe } from "./wire/http-rpc-pipe"
import type { SSEReaderOptions } from "./wire/reader-types"
import { createSseFramePipe } from "./wire/sse-pipe"
import { createWsSessionPipe } from "./wire/ws-pipe"

export const ACP_CONNECTION_ID_HEADER = "Acp-Connection-Id"

export type RemoteSessionViewOptions = RemoteViewOptions &
  Pick<SSEReaderOptions, "headers" | "_fetch"> & {
    _WebSocket?: typeof WebSocket
  }

function viewerOptions(agentId: string, baseUrl: string, opts: RemoteSessionViewOptions) {
  const headers: Record<string, string> = {}
  let canonicalId: string | undefined
  let legacyId: string | undefined
  for (const [name, value] of Object.entries(opts.headers ?? {})) {
    const key = name.toLowerCase()
    if (key === VIEWER_ID_HEADER.toLowerCase()) canonicalId = value
    else if (key === ACP_CONNECTION_ID_HEADER.toLowerCase()) legacyId = value
    else headers[name] = value
  }
  const viewerId = canonicalId ?? legacyId ?? opts.viewerId ?? opts.connectionId ?? safeUUID()
  const base = baseUrl.replace(/\/$/, "")
  const backendBase = targetBackendBase(base)
  const apiBase = backendBase ?? base
  const viewerTarget: ViewerTarget = Object.freeze({ apiBase, agentId, viewerId })
  headers[VIEWER_ID_HEADER] = viewerId
  return {
    ...opts,
    headers,
    viewerTarget,
    baseUrl: apiBase,
    targetBackendBaseUrl: backendBase,
    detach: async () => detachViewer(viewerTarget, opts._fetch, headers),
  }
}

function targetBackendBase(connectionBase: string): string | undefined {
  const page = typeof location === "undefined" ? undefined : location
  try {
    const url = new URL(connectionBase || "/", page?.href ?? page?.origin)
    if (url.search || url.hash) return
    if (url.protocol === "ws:") url.protocol = "http:"
    if (url.protocol === "wss:") url.protocol = "https:"
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.origin + url.pathname.replace(/\/$/, "")
    }
  } catch {
    // No verifiable namespace for a malformed base or an SSR-relative URL.
    return undefined
  }
}

/** Constructs the HTTP/SSE view. The caller connects it when ready. */
export function createRemoteSessionView(
  agentId: string,
  baseUrl: string,
  opts: RemoteSessionViewOptions = {},
): RemoteSessionView {
  const target = viewerOptions(agentId, baseUrl, opts)
  const agentUrl = `${target.baseUrl}/api/agents/${encodeURIComponent(agentId)}`
  const pipe = {
    frames: createSseFramePipe(`${agentUrl}/events?snapshot=meta`, target),
    rpc: createHttpRpcPipe(agentUrl, target),
    history: createHttpHistoryPipe(`${agentUrl}/history`, target),
    close() {}, // FrameReader owns and aborts the SSE request.
  }
  return new RemoteSessionView(agentId, pipe, target)
}

export async function createRemoteView(
  opts: {
    agentId: string
    baseUrl?: string
    transport?: SessionTransport
    onViewCreated?: (view: RemoteSessionView) => void
  } & RemoteSessionViewOptions,
): Promise<RemoteSessionView> {
  const { agentId, baseUrl = beUrl(""), transport = "http", onViewCreated, ...rest } = opts
  let view: RemoteSessionView
  if (transport === "ws") {
    const target = viewerOptions(agentId, baseUrl, rest)
    const query = new URLSearchParams({ viewerId: target.viewerTarget.viewerId, snapshot: "meta" })
    const path = `${WS_AGENT_PATH_PREFIX}${encodeURIComponent(agentId)}?${query}`
    const url = (target.baseUrl || "ws://ssr-stub").replace(/^http/, "ws") + path
    const historyUrl = `${target.baseUrl}/api/agents/${encodeURIComponent(agentId)}/history`
    const history = createHttpHistoryPipe(historyUrl, target)
    view = new RemoteSessionView(
      agentId,
      createWsSessionPipe(url, { _WebSocket: rest._WebSocket, history }),
      target,
    )
  } else {
    view = createRemoteSessionView(agentId, baseUrl, rest)
  }
  try {
    onViewCreated?.(view)
    await view.connect()
    return view
  } catch (error) {
    if (!onViewCreated) void view.close("discard-opening-view")
    throw error
  }
}

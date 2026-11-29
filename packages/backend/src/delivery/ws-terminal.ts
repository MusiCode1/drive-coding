import { createLogger } from "@drive-coding/core/log"
import type { IncomingMessage } from "node:http"
import { Socket } from "node:net"
import { WebSocket } from "ws"
import type { TerminalAuthOk } from "../terminal/access.js"
import type { TerminalAccessVerifier } from "../terminal/access.js"
import {
  TERMINAL_LIVENESS_MS,
  TERMINAL_OUTPUT_BACKPRESSURE_BYTES,
  TERMINAL_PING_INTERVAL_MS,
  TERMINAL_WS_AUTH_EXPIRED,
  TERMINAL_WS_BUSY,
  TERMINAL_WS_ENDED,
} from "../terminal/constants.js"
import type { TerminalRegistry } from "../terminal/registry.js"
import { buildMinimalShellEnv } from "../terminal/minimal-env.js"
import { tmuxAttachCmd } from "../terminal/tmux.js"
import { parseTerminalWsControl } from "../terminal/ws-control.js"

const log = createLogger("backend.ws.terminal")

type ActiveClient = {
  ws: WebSocket
  terminalId: string
  lastLivenessAt: number
  lastBuffered: number
  attachProc: { kill: (code?: number) => void } | null
  bunTerminal: InstanceType<typeof Bun.Terminal> | null
  pingTimer: ReturnType<typeof setInterval>
  expTimer: ReturnType<typeof setTimeout> | null
  unackedBytes: number
  outboundQueue: Uint8Array[]
}

function headersFromReq(req: IncomingMessage): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    headers[k] = Array.isArray(v) ? v[0] : v
  }
  return headers
}

export function rejectUpgrade(socket: Socket, status: number, message: string): void {
  const body = message
  const lines = [
    `HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}`,
    "Connection: close",
    "Content-Type: text/plain",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "",
    body,
  ]
  socket.write(lines.join("\r\n"))
  socket.destroy()
}

export function createTerminalWsHandler(deps: {
  terminal: TerminalRegistry
  access: TerminalAccessVerifier
  env: NodeJS.ProcessEnv
}): {
  authenticateUpgrade: (
    req: IncomingMessage,
    terminalId: string,
  ) => Promise<{ ok: true; auth: TerminalAuthOk } | { ok: false; status: number; message: string }>
  isBusy: (terminalId: string) => boolean
  attach: (ws: WebSocket, terminalId: string, auth: TerminalAuthOk) => void
} {
  const active = new Map<string, ActiveClient>()

  function markLiveness(client: ActiveClient, ws: WebSocket): void {
    const now = Date.now()
    const buf = ws.bufferedAmount
    if (buf < client.lastBuffered) {
      client.lastLivenessAt = now
    }
    client.lastBuffered = buf
  }

  function flushOutbound(client: ActiveClient, ws: WebSocket): void {
    while (client.outboundQueue.length > 0) {
      if (client.unackedBytes >= TERMINAL_OUTPUT_BACKPRESSURE_BYTES) return
      if (ws.bufferedAmount >= TERMINAL_OUTPUT_BACKPRESSURE_BYTES) return
      const chunk = client.outboundQueue[0]
      if (!chunk) break
      ws.send(chunk, { binary: true })
      client.unackedBytes += chunk.byteLength
      client.outboundQueue.shift()
    }
  }

  function enqueueOutbound(client: ActiveClient, ws: WebSocket, data: Uint8Array): void {
    client.outboundQueue.push(data)
    flushOutbound(client, ws)
  }

  function detachClient(client: ActiveClient, ws: WebSocket): void {
    clearInterval(client.pingTimer)
    if (client.expTimer) clearTimeout(client.expTimer)
    client.bunTerminal?.close()
    client.attachProc?.kill()
    if (client.ws === ws) active.delete(client.terminalId)
  }

  async function authenticateUpgrade(
    req: IncomingMessage,
    terminalId: string,
  ): Promise<{ ok: true; auth: TerminalAuthOk } | { ok: false; status: number; message: string }> {
    const headers = headersFromReq(req)
    const auth = await deps.access.verifyWs(headers, headers.origin)
    if (!("email" in auth)) {
      return { ok: false, status: auth.status, message: auth.message }
    }
    const rec = deps.terminal.assertOwner(terminalId, auth.email)
    if (!rec) {
      return { ok: false, status: 404, message: "ended" }
    }
    return { ok: true, auth }
  }

  function isBusy(terminalId: string): boolean {
    const existing = active.get(terminalId)
    return existing !== undefined && existing.ws.readyState === WebSocket.OPEN
  }

  function attach(ws: WebSocket, terminalId: string, auth: TerminalAuthOk): void {
    const rec = deps.terminal.assertOwner(terminalId, auth.email)
    if (!rec) {
      ws.close(TERMINAL_WS_ENDED, "ended")
      return
    }

    const session = deps.terminal.tmuxAttachSession(terminalId)
    const socketPath = deps.terminal.tmuxSocketPath()
    if (!session) {
      ws.close(TERMINAL_WS_ENDED, "ended")
      return
    }

    const msUntilExp = auth.expiresAt - Date.now()
    if (msUntilExp <= 0) {
      ws.close(TERMINAL_WS_AUTH_EXPIRED, "token expired")
      return
    }

    const client: ActiveClient = {
      ws,
      terminalId,
      lastLivenessAt: Date.now(),
      lastBuffered: 0,
      attachProc: null,
      bunTerminal: null,
      unackedBytes: 0,
      outboundQueue: [],
      expTimer: setTimeout(() => {
        ws.close(TERMINAL_WS_AUTH_EXPIRED, "token expired")
      }, msUntilExp),
      pingTimer: setInterval(() => {
        const e = active.get(terminalId)
        if (!e || e.ws !== ws) return
        markLiveness(e, ws)
        if (Date.now() - e.lastLivenessAt > TERMINAL_LIVENESS_MS) {
          log.info({ terminalId }, "terminal ws liveness timeout")
          ws.terminate()
          return
        }
        ws.ping()
      }, TERMINAL_PING_INTERVAL_MS),
    }
    client.expTimer.unref?.()
    ;(client.pingTimer as { unref?: () => void }).unref?.()

    const bunTerminal = new Bun.Terminal({
      cols: 80,
      rows: 24,
      data(_t, data) {
        const c = active.get(terminalId)
        if (!c || c.ws.readyState !== WebSocket.OPEN) return
        markLiveness(c, ws)
        enqueueOutbound(c, ws, data)
      },
      drain() {
        const c = active.get(terminalId)
        if (c) flushOutbound(c, ws)
      },
    })

    const cmd = tmuxAttachCmd(socketPath, session)
    const shellEnv = buildMinimalShellEnv(deps.env, rec.cwd)
    const attachProc = Bun.spawn(cmd, { terminal: bunTerminal, env: shellEnv, cwd: rec.cwd })
    client.attachProc = attachProc
    client.bunTerminal = bunTerminal

    ws.on("pong", () => {
      client.lastLivenessAt = Date.now()
    })

    ws.on("message", (raw) => {
      const msg = parseTerminalWsControl(raw)
      if (!msg) return
      if (msg.type === "input") {
        bunTerminal.write(msg.data)
      } else if (msg.type === "resize") {
        bunTerminal.resize(msg.cols, msg.rows)
      } else if (msg.type === "ack") {
        client.unackedBytes = Math.max(0, client.unackedBytes - msg.bytes)
        markLiveness(client, ws)
        flushOutbound(client, ws)
      }
    })

    ws.on("close", () => detachClient(client, ws))
    ws.on("error", () => detachClient(client, ws))

    active.set(terminalId, client)
    log.info({ terminalId, email: auth.email }, "terminal ws attached")
  }

  return { authenticateUpgrade, isBusy, attach }
}

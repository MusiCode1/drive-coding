import { type IncomingMessage, STATUS_CODES } from "node:http"
import type { Duplex } from "node:stream"
import { createLogger } from "@drive-coding/core/log"
import { WebSocket } from "ws"
import type { TerminalAccessVerifier, TerminalAuthOk } from "../terminal/access.js"
import {
  TERMINAL_LIVENESS_MS,
  TERMINAL_PING_INTERVAL_MS,
  TERMINAL_WS_AUTH_EXPIRED,
  TERMINAL_WS_ENDED,
} from "../terminal/constants.js"
import { buildMinimalShellEnv } from "../terminal/minimal-env.js"
import type { TerminalRegistry } from "../terminal/registry.js"
import { tmuxAttachCmd, tmuxHasSession } from "../terminal/tmux.js"
import { parseTerminalWsControl } from "../terminal/ws-control.js"
import { TerminalOutput } from "../terminal/ws-output.js"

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
  output: TerminalOutput
}

function headersFromReq(req: IncomingMessage): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    headers[k] = Array.isArray(v) ? v[0] : v
  }
  return headers
}

export function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  const reason = STATUS_CODES[status]
  const lines = [
    `HTTP/1.1 ${status} ${reason}`,
    "Connection: close",
    "Content-Type: text/plain",
    `Content-Length: ${Buffer.byteLength(message)}`,
    "",
    message,
  ]
  socket.end(lines.join("\r\n"))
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

  function flushOutbound({ output, ws }: ActiveClient): void {
    if (ws.readyState !== WebSocket.OPEN) return
    output.flush(
      () => ws.bufferedAmount,
      (chunk) =>
        ws.send(chunk, { binary: true }, (error) => {
          if (error) ws.terminate()
        }),
    )
  }

  function detachClient(client: ActiveClient): void {
    if (active.get(client.terminalId) !== client) return
    active.delete(client.terminalId)
    clearInterval(client.pingTimer)
    if (client.expTimer) clearTimeout(client.expTimer)
    client.bunTerminal?.close()
    client.attachProc?.kill()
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
      output: new TerminalOutput(),
      expTimer: null,
      pingTimer: setInterval(() => {
        const e = active.get(terminalId)
        if (!e || e.ws !== ws) return
        markLiveness(e, ws)
        if (Date.now() - e.lastLivenessAt > TERMINAL_LIVENESS_MS) {
          log.info({ terminalId }, "terminal ws liveness timeout")
          ws.terminate()
          return
        }
        flushOutbound(e)
        ws.ping()
      }, TERMINAL_PING_INTERVAL_MS),
    }
    client.pingTimer.unref?.()
    active.set(terminalId, client)
    ws.on("close", () => detachClient(client))
    ws.on("error", () => detachClient(client))

    function scheduleExpiry(): void {
      const remaining = auth.expiresAt - Date.now()
      if (remaining <= 0) {
        detachClient(client)
        ws.close(TERMINAL_WS_AUTH_EXPIRED, "token expired")
        return
      }
      client.expTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647))
      client.expTimer.unref?.()
    }
    scheduleExpiry()
    if (active.get(terminalId) !== client) return

    try {
      client.bunTerminal = new Bun.Terminal({
        cols: 80,
        rows: 24,
        data(_terminal, data) {
          if (active.get(terminalId) !== client || ws.readyState !== WebSocket.OPEN) return
          markLiveness(client, ws)
          if (!client.output.enqueue(data)) {
            detachClient(client)
            ws.close(1013, "terminal output queue limit")
            return
          }
          flushOutbound(client)
        },
        drain() {
          if (active.get(terminalId) === client) flushOutbound(client)
        },
      })
      const terminal = client.bunTerminal
      const attachProc = Bun.spawn(tmuxAttachCmd(socketPath, session), {
        terminal,
        env: buildMinimalShellEnv(deps.env, rec.cwd),
        cwd: rec.cwd,
      })
      client.attachProc = attachProc
      void attachProc.exited.then(() => {
        if (active.get(terminalId) !== client) return
        const ended =
          !deps.terminal.assertOwner(terminalId, auth.email) || !tmuxHasSession(socketPath, session)
        detachClient(client)
        if (ended) ws.close(TERMINAL_WS_ENDED, "ended")
        else ws.close(1011, "terminal client exited")
      })
    } catch (err) {
      detachClient(client)
      ws.close(1011, "terminal client could not start")
      log.warn({ err, terminalId }, "terminal attach failed")
      return
    }

    ws.on("pong", () => {
      client.lastLivenessAt = Date.now()
    })

    ws.on("message", (raw, isBinary) => {
      const terminal = client.bunTerminal
      if (!terminal || isBinary || active.get(terminalId) !== client) return
      const msg = parseTerminalWsControl(raw)
      if (!msg) return
      if (msg.type === "input") {
        terminal.write(msg.data)
      } else if (msg.type === "resize") {
        terminal.resize(msg.cols, msg.rows)
      } else if (msg.type === "ack") {
        if (!client.output.acknowledge(msg.bytes)) return
        client.lastLivenessAt = Date.now()
        flushOutbound(client)
      }
    })

    log.info({ terminalId }, "terminal ws attached")
  }

  return { authenticateUpgrade, isBusy, attach }
}

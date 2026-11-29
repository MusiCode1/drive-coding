import { createLogger } from "@drive-coding/core/log"
import type { IncomingMessage } from "node:http"
import { WebSocket } from "ws"
import {
  TERMINAL_LIVENESS_MS,
  TERMINAL_OUTPUT_BACKPRESSURE_BYTES,
  TERMINAL_PING_INTERVAL_MS,
  TERMINAL_WS_AUTH_EXPIRED,
  TERMINAL_WS_BUSY,
  TERMINAL_WS_ENDED,
} from "../terminal/constants.js"
import type { TerminalAccessVerifier } from "../terminal/access.js"
import type { TerminalRegistry } from "../terminal/registry.js"
import { buildMinimalShellEnv } from "../terminal/minimal-env.js"
import { tmuxAttachCmd } from "../terminal/tmux.js"

const log = createLogger("backend.ws.terminal")

type ActiveClient = {
  ws: WebSocket
  terminalId: string
  lastLivenessAt: number
  lastBuffered: number
  attachProc: { kill: (code?: number) => void } | null
  bunTerminal: InstanceType<typeof Bun.Terminal> | null
  pingTimer: ReturnType<typeof setInterval>
  paused: boolean
  pendingAck: number
}

export function createTerminalWsHandler(deps: {
  terminal: TerminalRegistry
  access: TerminalAccessVerifier
  env: NodeJS.ProcessEnv
}): {
  onUpgrade: (req: IncomingMessage, ws: WebSocket, terminalId: string) => Promise<void>
} {
  const active = new Map<string, ActiveClient>()

  function markLiveness(client: ActiveClient, ws: WebSocket): void {
    const now = Date.now()
    const buf = ws.bufferedAmount
    if (buf < client.lastBuffered) {
      client.lastLivenessAt = now
    }
    client.lastBuffered = buf
    if (buf < TERMINAL_OUTPUT_BACKPRESSURE_BYTES / 2) {
      client.paused = false
    }
  }

  function detachClient(client: ActiveClient, ws: WebSocket): void {
    clearInterval(client.pingTimer)
    client.bunTerminal?.close()
    client.attachProc?.kill()
    if (client.ws === ws) active.delete(client.terminalId)
  }

  async function onUpgrade(req: IncomingMessage, ws: WebSocket, terminalId: string): Promise<void> {
    const headers: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      headers[k] = Array.isArray(v) ? v[0] : v
    }
    const auth = await deps.access.verifyWs(headers, headers.origin)
    if (!("email" in auth)) {
      ws.close(TERMINAL_WS_AUTH_EXPIRED, auth.message)
      return
    }
    const rec = deps.terminal.assertOwner(terminalId, auth.email)
    if (!rec) {
      ws.close(TERMINAL_WS_ENDED, "ended")
      return
    }
    const existing = active.get(terminalId)
    if (existing && existing.ws.readyState === WebSocket.OPEN) {
      ws.close(TERMINAL_WS_BUSY, "busy")
      return
    }

    const session = deps.terminal.tmuxAttachSession(terminalId)
    const socketPath = deps.terminal.tmuxSocketPath()
    if (!session) {
      ws.close(TERMINAL_WS_ENDED, "ended")
      return
    }

    let outputPaused = false
    const bunTerminal = new Bun.Terminal({
      cols: 80,
      rows: 24,
      data(_t, data) {
        const client = active.get(terminalId)
        if (!client || client.ws.readyState !== WebSocket.OPEN) return
        markLiveness(client, ws)
        if (ws.bufferedAmount > TERMINAL_OUTPUT_BACKPRESSURE_BYTES) {
          outputPaused = true
          client.paused = true
          return
        }
        ws.send(data, { binary: true })
        client.pendingAck += data.byteLength
      },
      drain() {
        outputPaused = false
      },
    })

    const cmd = tmuxAttachCmd(socketPath, session)
    const shellEnv = buildMinimalShellEnv(deps.env, rec.cwd)
    const attachProc = Bun.spawn(cmd, { terminal: bunTerminal, env: shellEnv, cwd: rec.cwd })

    const client: ActiveClient = {
      ws,
      terminalId,
      lastLivenessAt: Date.now(),
      lastBuffered: 0,
      attachProc,
      bunTerminal,
      paused: false,
      pendingAck: 0,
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
    ;(client.pingTimer as { unref?: () => void }).unref?.()

    ws.on("pong", () => {
      client.lastLivenessAt = Date.now()
    })

    ws.on("message", (raw) => {
      if (typeof raw === "string") {
        try {
          const msg = JSON.parse(raw) as {
            type: string
            data?: string
            cols?: number
            rows?: number
            bytes?: number
          }
          if (msg.type === "input" && typeof msg.data === "string") {
            if (!outputPaused) bunTerminal.write(msg.data)
          } else if (
            msg.type === "resize" &&
            typeof msg.cols === "number" &&
            typeof msg.rows === "number"
          ) {
            bunTerminal.resize(msg.cols, msg.rows)
          } else if (msg.type === "ack" && typeof msg.bytes === "number") {
            client.pendingAck = Math.max(0, client.pendingAck - msg.bytes)
            markLiveness(client, ws)
          }
        } catch {
          // ignore malformed control messages
        }
      }
    })

    ws.on("close", () => detachClient(client, ws))
    ws.on("error", () => detachClient(client, ws))

    active.set(terminalId, client)
    log.info({ terminalId, email: auth.email }, "terminal ws attached")
  }

  return { onUpgrade }
}

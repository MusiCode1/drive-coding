/**
 * engines/terminal/session.ts — xterm + PTY WebSocket owner (slice standalone-terminal).
 *
 * Server sends raw binary PTY bytes; client sends JSON input/resize/ack (flow control).
 */

import { beWsUrl } from "$lib/util/be-url"

export const TERMINAL_WS_BUSY = 4409
export const TERMINAL_WS_ENDED = 4410
export const TERMINAL_WS_AUTH_EXPIRED = 4401

export const TERMINAL_WS_BUSY_RETRY_MS = 800
const MAX_BUSY_RETRIES = 30

export type TerminalResize = { cols: number; rows: number }

export type TerminalSessionCallbacks = {
  onEnded(): void
  onAuthExpired(): void
  onTransportError(message: string): void
}

type WsFactory = (url: string) => WebSocket

type XtermModule = typeof import("@xterm/xterm")
type FitModule = typeof import("@xterm/addon-fit")

export type TerminalSessionHandle = {
  mount(container: HTMLElement): Promise<void>
  focus(): void
  disconnect(): void
}

export function createTerminalSessionEngine(deps: {
  terminalId: string
  callbacks: TerminalSessionCallbacks
  wsFactory?: WsFactory
}): TerminalSessionHandle {
  let container: HTMLElement | null = null
  let term: import("@xterm/xterm").Terminal | null = null
  let fit: import("@xterm/addon-fit").FitAddon | null = null
  let ws: WebSocket | null = null
  let stopped = true
  let busyRetries = 0
  let resizeObserver: ResizeObserver | null = null
  let modulesLoaded = false

  const wsFactory = deps.wsFactory ?? ((url: string) => new WebSocket(url))

  async function loadModules(): Promise<{ xterm: XtermModule; fit: FitModule }> {
    const [xterm, fitMod] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")])
    await import("@xterm/xterm/css/xterm.css")
    return { xterm, fit: fitMod }
  }

  function sendJson(payload: Record<string, unknown>): void {
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify(payload))
  }

  function pushResize(): void {
    if (!term || !fit) return
    fit.fit()
    sendJson({ type: "resize", cols: term.cols, rows: term.rows })
  }

  function scheduleBusyRetry(): void {
    if (stopped) return
    if (busyRetries >= MAX_BUSY_RETRIES) {
      deps.callbacks.onTransportError("terminal busy — give up")
      return
    }
    busyRetries += 1
    setTimeout(() => {
      if (!stopped) connect()
    }, TERMINAL_WS_BUSY_RETRY_MS)
  }

  function onWsMessage(ev: MessageEvent): void {
    if (!term) return
    const data = ev.data
    if (typeof data === "string") return
    if (data instanceof ArrayBuffer) {
      writeBinary(new Uint8Array(data))
      return
    }
    if (ArrayBuffer.isView(data)) {
      writeBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    }
  }

  function writeBinary(chunk: Uint8Array): void {
    if (!term) return
    term.write(chunk, () => {
      sendJson({ type: "ack", bytes: chunk.byteLength })
    })
  }

  function connect(): void {
    if (stopped) return
    const url = beWsUrl(`/ws/terminal/${encodeURIComponent(deps.terminalId)}`)
    try {
      ws = wsFactory(url)
    } catch (e) {
      deps.callbacks.onTransportError(String(e))
      return
    }
    ws.binaryType = "arraybuffer"
    ws.addEventListener("open", () => {
      busyRetries = 0
      pushResize()
    })
    ws.addEventListener("message", onWsMessage)
    ws.addEventListener("close", (ev) => {
      ws = null
      if (stopped) return
      if (ev.code === TERMINAL_WS_BUSY) {
        scheduleBusyRetry()
        return
      }
      if (ev.code === TERMINAL_WS_ENDED) {
        deps.callbacks.onEnded()
        return
      }
      if (ev.code === TERMINAL_WS_AUTH_EXPIRED) {
        deps.callbacks.onAuthExpired()
        return
      }
      deps.callbacks.onTransportError(`ws closed (${ev.code})`)
    })
    ws.addEventListener("error", () => {
      // close handler decides next step
    })
  }

  return {
    async mount(el: HTMLElement): Promise<void> {
      if (!modulesLoaded) {
        const mods = await loadModules()
        term = new mods.xterm.Terminal({
          cursorBlink: true,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
          fontSize: 14,
          theme: { background: "#0a0a0a" },
          scrollback: 5000,
        })
        fit = new mods.fit.FitAddon()
        term.loadAddon(fit)
        modulesLoaded = true
      }
      container = el
      const activeTerm = term
      if (!activeTerm) return
      activeTerm.open(el)
      activeTerm.onData((data) => sendJson({ type: "input", data }))
      resizeObserver = new ResizeObserver(() => pushResize())
      resizeObserver.observe(el)
      stopped = false
      connect()
      pushResize()
    },

    focus(): void {
      term?.focus()
    },

    disconnect(): void {
      stopped = true
      resizeObserver?.disconnect()
      resizeObserver = null
      try {
        ws?.close()
      } catch {
        // already closed
      }
      ws = null
      term?.dispose()
      term = null
      fit = null
      modulesLoaded = false
      if (container) container.replaceChildren()
      container = null
    },
  }
}

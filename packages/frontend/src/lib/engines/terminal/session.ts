/**
 * engines/terminal/session.ts — xterm + PTY WebSocket owner (slice standalone-terminal).
 *
 * Server sends raw binary PTY bytes; client sends JSON input/resize/ack (flow control).
 */

export const TERMINAL_WS_BUSY = 4409
export const TERMINAL_WS_ENDED = 4410
export const TERMINAL_WS_AUTH_EXPIRED = 4401

export const TERMINAL_WS_BUSY_RETRY_MS = 800
const MAX_RETRIES = 30

export type TerminalResize = { cols: number; rows: number }

export type TerminalSessionCallbacks = {
  onReady?(): void
  onRetry?(busy: boolean): void
  onEnded(): void
  onAuthExpired(): void
  onTransportError(message: string, closeCode?: number): void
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
  let retries = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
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

  function scheduleRetry(code: number): void {
    if (stopped) return
    if (retries >= MAX_RETRIES) {
      deps.callbacks.onTransportError(`ws closed (${code})`, code)
      return
    }
    retries += 1
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      connect()
    }, TERMINAL_WS_BUSY_RETRY_MS)
  }

  function onWsMessage(socket: WebSocket, ev: MessageEvent): void {
    if (!term || socket !== ws) return
    const data = ev.data
    if (typeof data === "string") return
    if (data instanceof ArrayBuffer) {
      writeBinary(socket, new Uint8Array(data))
      return
    }
    if (ArrayBuffer.isView(data)) {
      writeBinary(socket, new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    }
  }

  function writeBinary(socket: WebSocket, chunk: Uint8Array): void {
    if (!term) return
    retries = 0
    term.write(chunk, () => {
      if (socket !== ws) return
      sendJson({ type: "ack", bytes: chunk.byteLength })
    })
  }

  function connect(): void {
    if (stopped) return
    const url = new URL(`/ws/terminal/${encodeURIComponent(deps.terminalId)}`, window.location.href)
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    let socket: WebSocket
    try {
      socket = wsFactory(url.href)
    } catch (e) {
      deps.callbacks.onTransportError(String(e))
      return
    }
    ws = socket
    let ready = false
    socket.binaryType = "arraybuffer"
    socket.addEventListener("open", () => {
      if (socket === ws) pushResize()
    })
    socket.addEventListener("message", (ev) => {
      if (socket !== ws) return
      onWsMessage(socket, ev)
      if (!ready) {
        ready = true
        deps.callbacks.onReady?.()
      }
    })
    socket.addEventListener("close", (ev) => {
      if (socket !== ws) return
      ws = null
      if (stopped) return
      if (ev.code === TERMINAL_WS_BUSY || ev.code === 1006 || ev.code === 1013) {
        deps.callbacks.onRetry?.(ev.code === TERMINAL_WS_BUSY)
        scheduleRetry(ev.code)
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
  }

  return {
    async mount(el: HTMLElement): Promise<void> {
      stopped = false
      if (!modulesLoaded) {
        const mods = await loadModules()
        if (stopped) return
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
      connect()
      pushResize()
    },

    focus(): void {
      term?.focus()
    },

    disconnect(): void {
      stopped = true
      clearTimeout(retryTimer)
      retryTimer = undefined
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

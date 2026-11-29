import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createTerminalSessionEngine,
  TERMINAL_WS_AUTH_EXPIRED,
  TERMINAL_WS_BUSY,
  TERMINAL_WS_BUSY_RETRY_MS,
  TERMINAL_WS_ENDED,
} from "./session"

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80
    rows = 24
    loadAddon = vi.fn()
    open = vi.fn()
    onData = vi.fn()
    write = vi.fn((_c: unknown, cb?: () => void) => cb?.())
    focus = vi.fn()
    dispose = vi.fn()
  },
}))

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn()
  },
}))

vi.mock("@xterm/xterm/css/xterm.css", () => ({}))

type WsListeners = Record<string, Set<(ev?: unknown) => void>>

function mockSocket(url: string) {
  const listeners: WsListeners = {}
  const ws = {
    url,
    readyState: 0,
    binaryType: "arraybuffer",
    sent: [] as string[],
    addEventListener(type: string, fn: (ev?: unknown) => void) {
      listeners[type] ??= new Set()
      listeners[type].add(fn)
    },
    removeEventListener: vi.fn(),
    send(data: string) {
      ws.sent.push(data)
    },
    close: vi.fn(),
    emit(type: string, ev?: unknown) {
      for (const fn of listeners[type] ?? []) fn(ev)
    },
    OPEN: 1,
  }
  Object.defineProperty(ws, "readyState", { get: () => 1 })
  return ws
}

function fakeHost(): HTMLElement {
  return { replaceChildren: vi.fn() } as unknown as HTMLElement
}

describe("terminal-session engine", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { href: "https://app.test/chat" } })
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn()
        disconnect = vi.fn()
      },
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("retries on 4409 busy", async () => {
    vi.useFakeTimers()
    const sockets: ReturnType<typeof mockSocket>[] = []
    const engine = createTerminalSessionEngine({
      terminalId: "t1",
      callbacks: { onEnded: vi.fn(), onAuthExpired: vi.fn(), onTransportError: vi.fn() },
      wsFactory: (url) => {
        const s = mockSocket(url)
        sockets.push(s)
        queueMicrotask(() => s.emit("open"))
        queueMicrotask(() => s.emit("close", { code: TERMINAL_WS_BUSY }))
        return s as unknown as WebSocket
      },
    })
    const host = fakeHost()
    await engine.mount(host)
    expect(sockets[0]?.url).toBe("wss://app.test/ws/terminal/t1")
    await vi.advanceTimersByTimeAsync(TERMINAL_WS_BUSY_RETRY_MS + 10)
    expect(sockets.length).toBeGreaterThan(1)
    engine.disconnect()
  })

  it("limits retries even when busy connections complete the handshake before closing", async () => {
    vi.useFakeTimers()
    const onTransportError = vi.fn()
    const wsFactory = vi.fn((url: string) => {
      const socket = mockSocket(url)
      queueMicrotask(() => socket.emit("open"))
      queueMicrotask(() => socket.emit("close", { code: TERMINAL_WS_BUSY }))
      return socket as unknown as WebSocket
    })
    const engine = createTerminalSessionEngine({
      terminalId: "t1",
      callbacks: { onEnded: vi.fn(), onAuthExpired: vi.fn(), onTransportError },
      wsFactory,
    })
    await engine.mount(fakeHost())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wsFactory).toHaveBeenCalledTimes(31)
    expect(onTransportError).toHaveBeenCalledExactlyOnceWith("ws closed (4409)", TERMINAL_WS_BUSY)
    engine.disconnect()
  })

  it("surfaces ended and auth codes", async () => {
    const onEnded = vi.fn()
    const onAuthExpired = vi.fn()
    const engine = createTerminalSessionEngine({
      terminalId: "t2",
      callbacks: { onEnded, onAuthExpired, onTransportError: vi.fn() },
      wsFactory: (url) => {
        const s = mockSocket(url)
        queueMicrotask(() => s.emit("close", { code: TERMINAL_WS_ENDED }))
        return s as unknown as WebSocket
      },
    })
    await engine.mount(fakeHost())
    await Promise.resolve()
    expect(onEnded).toHaveBeenCalled()
    engine.disconnect()

    const auth = createTerminalSessionEngine({
      terminalId: "t3",
      callbacks: { onEnded: vi.fn(), onAuthExpired, onTransportError: vi.fn() },
      wsFactory: () => {
        const s = mockSocket("")
        queueMicrotask(() => s.emit("close", { code: TERMINAL_WS_AUTH_EXPIRED }))
        return s as unknown as WebSocket
      },
    })
    await auth.mount(fakeHost())
    await Promise.resolve()
    expect(onAuthExpired).toHaveBeenCalled()
    auth.disconnect()
  })
})

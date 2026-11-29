/**
 * terminal-page.svelte.ts — page VM for standalone PTY tab (no chat transport).
 */

import {
  type AgentTerminalState,
  deleteTerminalSession,
  getAgentTerminalState,
  openAgentTerminal,
  type TerminalDescriptor,
} from "$lib/adapters/terminal-api"
import {
  createTerminalSessionEngine,
  TERMINAL_WS_BUSY,
  type TerminalSessionHandle,
} from "$lib/engines/terminal/session"

export type TerminalPagePhase =
  | "loading"
  | "available"
  | "connecting"
  | "busy"
  | "busy-timeout"
  | "attached"
  | "ended"
  | "error"
  | "auth-expired"

export class TerminalPageVM {
  readonly #agentId: string
  readonly #autoOpen: boolean
  readonly #lifetime = new AbortController()

  phase = $state<TerminalPagePhase>("loading")
  descriptor = $state<TerminalDescriptor | null>(null)
  error = $state<string | null>(null)
  ending = $state(false)

  #engine: TerminalSessionHandle | null = null
  #mountEl: HTMLElement | null = null

  constructor(agentId: string, autoOpen: boolean) {
    this.#agentId = agentId
    this.#autoOpen = autoOpen
  }

  async bootstrap(): Promise<void> {
    this.phase = "loading"
    this.error = null
    try {
      const state = await getAgentTerminalState(this.#agentId, this.#lifetime.signal)
      if (this.#lifetime.signal.aborted) return
      await this.#applyServerState(state)
    } catch (e) {
      this.#fail(e)
    }
  }

  async #applyServerState(state: AgentTerminalState): Promise<void> {
    if (state.state === "ended") {
      this.descriptor = null
      this.phase = "ended"
      return
    }
    if (state.state === "available") {
      this.descriptor = null
      this.phase = "available"
      if (this.#autoOpen) await this.openShell()
      return
    }
    this.descriptor = state.terminal
    await this.#attachTransport(state.terminal.id)
  }

  async openShell(): Promise<void> {
    if (this.phase === "connecting" || this.phase === "busy" || this.phase === "attached") return
    this.phase = "connecting"
    this.error = null
    try {
      const desc = await openAgentTerminal(this.#agentId, this.#lifetime.signal)
      if (this.#lifetime.signal.aborted) return
      this.descriptor = desc
      await this.#attachTransport(desc.id)
    } catch (e) {
      this.#fail(e)
    }
  }

  async #attachTransport(terminalId: string): Promise<void> {
    if (this.#lifetime.signal.aborted) return
    this.phase = "connecting"
    if (!this.#mountEl) return
    this.#engine?.disconnect()
    const engine = createTerminalSessionEngine({
      terminalId,
      callbacks: {
        onReady: () => {
          this.phase = "attached"
          this.#engine?.focus()
        },
        onRetry: (busy) => {
          this.phase = busy ? "busy" : "connecting"
        },
        onEnded: () => {
          this.descriptor = null
          this.phase = "ended"
          this.#engine?.disconnect()
          this.#engine = null
        },
        onAuthExpired: () => {
          this.phase = "auth-expired"
          this.#engine?.disconnect()
          this.#engine = null
        },
        onTransportError: (message, closeCode) => {
          this.#fail(message, closeCode === TERMINAL_WS_BUSY ? "busy-timeout" : "error")
        },
      },
    })
    this.#engine = engine
    try {
      await engine.mount(this.#mountEl)
    } catch (e) {
      if (this.#engine === engine) this.#fail(e)
    }
  }

  bindMount(el: HTMLElement): void {
    this.#mountEl = el
    if (this.descriptor && this.phase === "connecting") {
      void this.#attachTransport(this.descriptor.id)
    }
  }

  async endShell(): Promise<void> {
    if (!this.descriptor || this.ending) return
    this.ending = true
    try {
      this.#engine?.disconnect()
      this.#engine = null
      await deleteTerminalSession(this.descriptor.id, this.#lifetime.signal)
      if (this.#lifetime.signal.aborted) return
      this.descriptor = null
      this.phase = "ended"
    } catch (e) {
      this.#fail(e)
    } finally {
      this.ending = false
    }
  }

  dispose(): void {
    this.#lifetime.abort()
    this.#engine?.disconnect()
    this.#engine = null
    this.#mountEl = null
  }

  #fail(error: unknown, phase: "error" | "busy-timeout" = "error"): void {
    if (this.#lifetime.signal.aborted) return
    this.#engine?.disconnect()
    this.#engine = null
    this.phase = phase
    this.error = error instanceof Error ? error.message : String(error)
  }
}

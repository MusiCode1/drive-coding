/**
 * menu-gate.svelte.ts — side-effect-free GET probe for session menu terminal links.
 */

import { probeAgentTerminalEnabled } from "$lib/adapters/terminal-api"

export class TerminalMenuGate {
  enabled = $state(false)

  constructor(
    private readonly agentId: () => string | null,
    private readonly connected: () => boolean,
  ) {
    $effect(() => {
      const id = this.agentId()
      const isOn = this.connected()
      if (!id || !isOn) {
        this.enabled = false
        return
      }
      const ac = new AbortController()
      this.enabled = false
      void probeAgentTerminalEnabled(id, ac.signal).then((ok) => {
        if (!ac.signal.aborted) this.enabled = ok
      })
      return () => ac.abort()
    })
  }
}

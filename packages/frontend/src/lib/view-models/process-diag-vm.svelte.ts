/**
 * Single-flight polling for GET /api/diag/processes (connect panel).
 */

import type { AgentProcessBlock, DiagProcessesResponse } from "@drive-coding/core"
import { getProcessDiag } from "$lib/adapters/system-api"
import { isPageHidden, onPageBecameVisible } from "$lib/util/page-visibility.svelte"
import { agentBlockMap } from "$lib/util/process-diag-display"

export class ProcessDiagVM {
  diag = $state<DiagProcessesResponse | null>(null)
  loading = $state(false)
  refreshFailed = $state(false)

  #inFlight: Promise<void> | null = null

  byAgentId = $derived.by(() => agentBlockMap(this.diag))

  get diagLoaded(): boolean {
    return this.diag !== null && !this.loading
  }

  blockFor(agentId: string): AgentProcessBlock | undefined {
    return this.byAgentId.get(agentId)
  }

  refresh = async (): Promise<void> => {
    if (this.#inFlight) return this.#inFlight
    this.loading = true
    this.#inFlight = (async () => {
      try {
        this.diag = await getProcessDiag()
        this.refreshFailed = false
      } catch {
        this.refreshFailed = true
      } finally {
        this.loading = false
        this.#inFlight = null
      }
    })()
    return this.#inFlight
  }

  /** One request per tick; also refresh when the tab becomes visible. */
  attachPolling(intervalMs: number): () => void {
    void this.refresh()
    const timer = setInterval(() => {
      if (isPageHidden()) return
      void this.refresh()
    }, intervalMs)
    const offVisible = onPageBecameVisible(() => {
      void this.refresh()
    })
    return () => {
      clearInterval(timer)
      offVisible()
    }
  }
}
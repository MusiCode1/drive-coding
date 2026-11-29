<script lang="ts">
import LoaderCircle from "@lucide/svelte/icons/loader-circle"
import { getI18n } from "$lib/context"
import type { HistoryState } from "$lib/view-models/history-state.svelte"
import { HISTORY_EDGE_HEIGHT, HISTORY_LOADING_DELAY_MS, observeHistoryEdge } from "./history-edge"

let { history, hasBubbles }: { history: HistoryState; hasBubbles: boolean } = $props()
const t = getI18n().t
const disabled = $derived(history.reloading || history.loadingOlder)
let loadingDelayElapsed = $state(false)
const showLoading = $derived(history.loadingOlder && loadingDelayElapsed)

$effect(() => {
  loadingDelayElapsed = false
  if (!history.loadingOlder) return

  const timer = setTimeout(() => {
    loadingDelayElapsed = true
  }, HISTORY_LOADING_DELAY_MS)
  return () => clearTimeout(timer)
})

function loadVisible(): void {
  if (hasBubbles && history.window.hasMore && !disabled && !history.error && !history.olderError) {
    void history.loadOlder()
  }
}
</script>

{#if hasBubbles || history.error}
  <div
    class="flex shrink-0 items-center justify-center gap-2 px-2 pb-1 text-center text-xs text-muted"
    style:height={`${HISTORY_EDGE_HEIGHT}px`}
    role="region"
    aria-label={t("chat.history.edge.label")}
    use:observeHistoryEdge={loadVisible}
  >
    {#if history.error}
      <span class="text-destructive">{t("chat.history.error")}</span>
      <button type="button" class="underline" disabled={disabled} onclick={() => void history.retry()}>
        {t("chat.history.retry")}
      </button>
    {:else if history.olderError}
      <span class="text-destructive">{t("chat.history.error")}</span>
      <button type="button" class="underline" disabled={disabled} onclick={() => void history.loadOlder()}>
        {t("chat.history.retry")}
      </button>
    {:else if history.window.hasMore}
      <button type="button" class="underline" hidden={showLoading} disabled={disabled} onclick={loadVisible}>
        {t("chat.history.loadOlder")}
      </button>
    {:else}
      <span class="history-start">{t("chat.history.start")}</span>
    {/if}
    <span role="status" class:loading={showLoading}>
      {#if showLoading}
        <LoaderCircle size={14} class="motion-safe:animate-spin" aria-hidden="true" />
        {t("chat.history.loadingOlder")}
      {/if}
    </span>
  </div>
{/if}

<style>
  [role="status"] {
    position: absolute;
  }

  [role="status"].loading {
    position: static;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .history-start {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .history-start::before,
  .history-start::after {
    content: "";
    inline-size: 1.25rem;
    border-block-start: 1px solid var(--border);
  }
</style>

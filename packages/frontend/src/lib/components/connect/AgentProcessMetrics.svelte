<script lang="ts">
import type { AgentProcessBlock } from "@drive-coding/core"
import { getI18n } from "$lib/context"
import { displayCpuMetric, displayRssMetric } from "$lib/util/process-diag-display"
import AgentProcessTree from "./AgentProcessTree.svelte"

interface Props {
  block: AgentProcessBlock | undefined
}

const { block }: Props = $props()

const i18n = getI18n()
const t = i18n.t

let expanded = $state(false)
let treeEl = $state<HTMLDivElement | null>(null)

// The list above scrolls inside a fixed-height panel; keep the opened tree visible.
$effect(() => {
  if (expanded && treeEl) treeEl.scrollIntoView({ block: "nearest" })
})

function summaryMetric(kind: ReturnType<typeof displayCpuMetric>): string {
  if (kind.kind === "warming") return t("processMetrics.warming")
  if (kind.kind === "unavailable") {
    return kind.reasonKey ? t(kind.reasonKey) : t("processMetrics.unavailable")
  }
  return kind.text
}

const providerDown = $derived(block != null && block.providerStatus === "unavailable")
</script>

{#if block}
  <div class="agent-metrics" data-testid="agent-process-metrics" title={block.unit ?? undefined}>
    <div class="summary">
    {#if providerDown}
      <span class="na" data-testid="agent-metrics-unavailable">
        {t("processMetrics.agentUnavailable")}
        {#if block.providerReason}
          ({t(
            block.providerReason === "timeout"
              ? "processMetrics.reason.timeout"
              : block.providerReason === "limit"
                ? "processMetrics.reason.limit"
                : "processMetrics.unavailable",
          )})
        {/if}
      </span>
    {:else}
      {#if block.unitCpu}
        <span data-testid="agent-unit-cpu">
          {t("processMetrics.cpu")}: {summaryMetric(displayCpuMetric(block.unitCpu))}
        </span>
      {/if}
      {#if block.unitMemory}
        <span data-testid="agent-unit-memory">
          {t("processMetrics.unitMemory")}: {summaryMetric(displayRssMetric(block.unitMemory))}
        </span>
      {/if}
      {#if block.processTotalRss}
        <span data-testid="agent-total-rss">
          Σ {t("processMetrics.rss")}: {summaryMetric(displayRssMetric(block.processTotalRss))}
        </span>
      {/if}
      {#if block.truncated}
        <span class="flag">{t("processMetrics.truncated")}</span>
      {/if}
    {/if}
    </div>
    {#if !providerDown && block.processes.length > 0}
      <button
        type="button"
        class="process-disclosure"
        data-testid="agent-process-toggle"
        aria-expanded={expanded}
        onclick={() => {
          expanded = !expanded
        }}
      >
        <span class="chevron" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
        {expanded ? t("processMetrics.collapseProcesses") : t("processMetrics.expandProcesses")}
        ({block.processes.length})
      </button>
    {/if}
    {#if expanded && !providerDown && block.processes.length > 0}
      <div class="tree" bind:this={treeEl}>
        <AgentProcessTree processes={block.processes} />
      </div>
    {/if}
  </div>
{/if}

<style>
  .agent-metrics {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    font-size: 0.7rem;
    color: var(--fg-dim);
    direction: ltr;
    width: 100%;
  }

  .summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 0.35rem;
    row-gap: 0.15rem;
  }

  .summary > * {
    white-space: nowrap;
  }

  /* Separator belongs to the next item, so a wrapped line never ends with a dangling dot. */
  .summary > * + *::before {
    content: "·";
    margin-inline-end: 0.35rem;
    opacity: 0.45;
    color: var(--fg-dim);
  }

  /* `.connect button:hover:not(:disabled)` paints an accent pill and sticks after a tap;
     the doubled scope outranks it in every state. */
  .agent-metrics .process-disclosure {
    align-self: flex-start;
  }

  .agent-metrics .process-disclosure,
  .agent-metrics .process-disclosure:hover:not(:disabled),
  .agent-metrics .process-disclosure:active,
  .agent-metrics .process-disclosure:focus {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    min-height: 0;
    padding: 0;
    margin: 0;
    border: none;
    background: none;
    box-shadow: none;
    color: var(--accent);
    font: inherit;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .process-disclosure:focus-visible {
    outline: 1px solid var(--accent);
    outline-offset: 2px;
  }

  .chevron {
    font-size: 0.65rem;
  }

  .tree {
    padding-inline-start: 0.15rem;
  }

  .na,
  .flag {
    color: var(--accent);
  }
</style>

<script lang="ts">
import type { AgentProcessBlock } from "@drive-coding/core"
import { getI18n } from "$lib/context"
import { displayCpuMetric, displayRssMetric } from "$lib/util/process-diag-display"
import AgentProcessTree from "./AgentProcessTree.svelte"

interface Props {
  block: AgentProcessBlock | undefined
  missing?: boolean
}

const { block, missing = false }: Props = $props()

const i18n = getI18n()
const t = i18n.t

let expanded = $state(false)

function summaryMetric(
  kind: ReturnType<typeof displayCpuMetric>,
): string {
  if (kind.kind === "warming") return t("processMetrics.warming")
  if (kind.kind === "unavailable") {
    return kind.reasonKey ? t(kind.reasonKey) : t("processMetrics.unavailable")
  }
  return kind.text
}

const providerDown = $derived(block != null && block.providerStatus === "unavailable")
</script>

{#if missing}
  <div class="agent-metrics" data-testid="agent-process-metrics">
    <span class="na" data-testid="agent-metrics-missing">{t("processMetrics.missing")}</span>
  </div>
{:else if block}
  <div class="agent-metrics" data-testid="agent-process-metrics">
    {#if providerDown}
      <span class="na" data-testid="agent-metrics-unavailable">
        {t("processMetrics.agentUnavailable")}
        {#if block.providerReason}
          ({t(
            block.providerReason === "timeout"
              ? "processMetrics.reason.timeout"
              : block.providerReason === "limit"
                ? "processMetrics.reason.limit"
                : block.providerReason === "unsupported"
                  ? "processMetrics.reason.unsupported"
                  : "processMetrics.unavailable",
          )})
        {/if}
      </span>
    {:else}
      {#if block.unit}
        <span class="unit" title={t("processMetrics.unit")}><bdi>{block.unit}</bdi></span>
      {/if}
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
      {#if block.processes.length > 0}
        <button
          type="button"
          class="process-disclosure"
          data-testid="agent-process-toggle"
          aria-expanded={expanded}
          onclick={() => {
            expanded = !expanded
          }}
        >
          {expanded ? t("processMetrics.collapseProcesses") : t("processMetrics.expandProcesses")}
          ({block.processes.length})
        </button>
      {/if}
      {#if block.truncated}
        <span class="flag">{t("processMetrics.truncated")}</span>
      {/if}
    {/if}
    {#if expanded && !providerDown && block.processes.length > 0}
      <AgentProcessTree processes={block.processes} />
    {/if}
  </div>
{/if}

<style>
  .agent-metrics {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.68rem;
    color: var(--fg-dim);
    direction: ltr;
    width: 100%;
  }

  .process-disclosure {
    align-self: flex-start;
    white-space: nowrap;
    padding: 0;
    margin: 0;
    border: none;
    background: none;
    color: var(--accent);
    cursor: pointer;
    font-size: inherit;
    text-decoration: underline;
  }

  .na,
  .flag {
    color: var(--accent);
  }

  .unit {
    font-family: monospace;
    max-width: 14rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
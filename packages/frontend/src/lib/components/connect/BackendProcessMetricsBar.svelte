<script lang="ts">
import type { DiagProcessesResponse } from "@drive-coding/core"
import { getI18n } from "$lib/context"
import {
  displayCpuMetric,
  displayRssMetric,
  isDiagSampleStale,
} from "$lib/util/process-diag-display"

interface Props {
  diag: DiagProcessesResponse | null
  pollIntervalMs: number
  refreshFailed: boolean
}

const { diag, pollIntervalMs, refreshFailed }: Props = $props()

const i18n = getI18n()
const t = i18n.t

function scalarText(
  kind: ReturnType<typeof displayCpuMetric>,
  warmKey: "processMetrics.warming",
  naKey: "processMetrics.unavailable",
): string {
  if (kind.kind === "warming") return t(warmKey)
  if (kind.kind === "unavailable") {
    return kind.reasonKey ? t(kind.reasonKey) : t(naKey)
  }
  return kind.text
}

const stale = $derived(
  refreshFailed || diag?.stale === true || (diag ? isDiagSampleStale(diag.backendSampledAt, Date.now(), pollIntervalMs) : false),
)
</script>

{#if diag}
  <div
    class="backend-metrics"
    role="status"
    data-testid="backend-process-metrics"
    class:stale
    class:truncated={diag.truncated}
  >
    <span class="label">{t("processMetrics.backend")}</span>
    <span class="sep">·</span>
    <span class="item" data-testid="backend-cpu">
      {t("processMetrics.cpu")}: {scalarText(displayCpuMetric(diag.backend.cpu), "processMetrics.warming", "processMetrics.unavailable")}
    </span>
    <span class="sep">·</span>
    <span class="item" data-testid="backend-rss">
      {t("processMetrics.rss")}: {scalarText(displayRssMetric(diag.backend.rss), "processMetrics.warming", "processMetrics.unavailable")}
    </span>
    <span class="sep">·</span>
    <span class="pid">pid {diag.backend.pid}</span>
    {#if !diag.launcherAvailable}
      <span class="sep">·</span>
      <span class="warn">{t("processMetrics.launcherOff")}</span>
    {/if}
    {#if diag.truncated}
      <span class="sep">·</span>
      <span class="warn">{t("processMetrics.truncated")}</span>
    {/if}
    {#if stale}
      <span class="sep">·</span>
      <span class="warn">{t("processMetrics.stale")}</span>
    {/if}
  </div>
{:else if refreshFailed}
  <div class="backend-metrics" role="status" data-testid="backend-process-metrics">
    <span class="label">{t("processMetrics.backend")}</span>
    <span class="warn">{t("processMetrics.unavailable")}</span>
  </div>
{/if}

<style>
  .backend-metrics {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem;
    padding: 0.4rem 0.9rem;
    font-size: 0.72rem;
    color: var(--fg-dim);
    border-bottom: 1px solid var(--border);
    direction: ltr;
  }

  .label {
    font-weight: 600;
    color: var(--fg);
  }

  .sep {
    opacity: 0.45;
  }

  .pid {
    font-family: monospace;
  }

  .warn {
    color: var(--accent);
  }

  .stale {
    opacity: 0.85;
  }
</style>
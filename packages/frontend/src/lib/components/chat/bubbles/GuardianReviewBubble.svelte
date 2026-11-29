<script lang="ts">
import { parseGuardianReview } from "@drive-coding/core/session"
import ShieldIcon from "@lucide/svelte/icons/shield"
import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert"
import ShieldCheckIcon from "@lucide/svelte/icons/shield-check"
import { getI18n, getSettings } from "$lib/context"
import type { ToolBubble } from "$lib/types/bubble"
import { prettyJson } from "$lib/util/tool-format"
import { settingBackedOpen } from "./setting-backed-open.svelte"

let { bubble }: { bubble: ToolBubble } = $props()
const t = getI18n().t
const tc = $derived(bubble.toolCall)
const review = $derived(parseGuardianReview(tc))
const open = settingBackedOpen(() => getSettings().showTools)

const STATUS_KEY = {
  approved: "chat.tool.guardian.status.approved",
  denied: "chat.tool.guardian.status.denied",
  aborted: "chat.tool.guardian.status.aborted",
  timed_out: "chat.tool.guardian.status.timedOut",
  in_progress: "chat.tool.guardian.status.inProgress",
} as const

const statusLabel = $derived(
  review && review.reviewStatus !== "unknown"
    ? t(STATUS_KEY[review.reviewStatus])
    : t(`chat.tool.status.${tc.status}`),
)
const riskLabel = $derived(
  review?.riskLevel === "low"
    ? t("chat.tool.guardian.risk.low")
    : review?.riskLevel === "medium"
      ? t("chat.tool.guardian.risk.medium")
      : review?.riskLevel === "high"
        ? t("chat.tool.guardian.risk.high")
        : review?.riskLevel,
)
const authLabel = $derived.by(() => {
  const a = review?.userAuthorization?.toLowerCase()
  return a === "low" || a === "medium" || a === "high" || a === "unknown"
    ? t(`chat.tool.guardian.authorization.${a}`)
    : review?.userAuthorization
})
const actionText = $derived(
  review?.action === undefined
    ? undefined
    : typeof review.action === "string"
      ? review.action
      : prettyJson(review.action),
)
</script>

<div
  class="rounded-xl border overflow-hidden text-[13px] min-w-0 max-w-[78%] w-full"
  style="background:var(--bg-card); border-color:var(--border)"
>
  <details class="group" bind:open={open.value}>
    <summary class="flex items-center gap-2 px-3 py-2 cursor-pointer list-none select-none flex-wrap">
      <span
        class="size-2 rounded-full shrink-0 status-{tc.status}"
        aria-label={statusLabel}
      ></span>

      <span class="inline-flex shrink-0" style="color:var(--fg-dim)" aria-hidden="true">
        {#if review?.reviewStatus === "approved"}
          <ShieldCheckIcon size={14} strokeWidth={1.75} />
        {:else if review?.reviewStatus === "denied" || review?.reviewStatus === "aborted"}
          <ShieldAlertIcon size={14} strokeWidth={1.75} />
        {:else}
          <ShieldIcon size={14} strokeWidth={1.75} />
        {/if}
      </span>

      <span class="font-medium truncate" style="color:var(--fg)">{t("chat.tool.guardian.title")}</span>

      <span class="guardian-badge verdict-{review?.reviewStatus ?? 'unknown'}">{statusLabel}</span>

      {#if riskLabel}
        <span class="guardian-badge risk-{review?.riskLevel ?? 'unknown'}">
          {t("chat.tool.guardian.risk")}: {riskLabel}
        </span>
      {/if}

      <span class="ms-auto text-[10px] opacity-50 transition-transform group-open:rotate-180" aria-hidden="true">▾</span>
    </summary>

    <div class="border-t flex flex-col gap-2 px-3 py-2" style="border-color:var(--border)" dir="auto">
      {#if actionText}
        <div>
          <div class="section-label">{t("chat.tool.guardian.action")}</div>
          <pre dir="ltr">{actionText}</pre>
        </div>
      {/if}

      {#if authLabel}
        <div>
          <div class="section-label">{t("chat.tool.guardian.authorization")}</div>
          <div class="text-[12px]" style="color:var(--fg)">{authLabel}</div>
        </div>
      {/if}

      {#if review?.rationale}
        <div>
          <div class="section-label">{t("chat.tool.guardian.rationale")}</div>
          <div class="text-[12px] leading-relaxed" style="color:var(--fg-dim)">{review.rationale}</div>
        </div>
      {/if}
    </div>
  </details>
</div>

<style>
  .status-pending { background: var(--fg-dim); }
  .status-in_progress { background: #f97316; animation: pulse 1s ease-in-out infinite; }
  .status-completed { background: #22c55e; }
  .status-failed { background: #ef4444; }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.4; } }

  .guardian-badge {
    font-size: 0.6875rem;
    font-weight: 600;
    padding-block: 0.1rem;
    padding-inline: 0.45rem;
    border-radius: 9999px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg-dim);
  }
  .verdict-approved { background: rgba(34, 197, 94, 0.15); color: #4ade80; border-color: rgba(34, 197, 94, 0.3); }
  .verdict-denied { background: rgba(239, 68, 68, 0.15); color: #f87171; border-color: rgba(239, 68, 68, 0.3); }
  .verdict-aborted { background: rgba(249, 115, 22, 0.15); color: #fb923c; border-color: rgba(249, 115, 22, 0.3); }
  .verdict-in_progress { background: rgba(249, 115, 22, 0.12); color: #fb923c; }

  .risk-high, .risk-critical { color: #f87171; border-color: rgba(239, 68, 68, 0.3); }
  .risk-medium { color: #fb923c; border-color: rgba(249, 115, 22, 0.3); }
  .risk-low { color: #4ade80; border-color: rgba(34, 197, 94, 0.3); }

  .section-label {
    font-size: 0.7rem;
    font-weight: 600;
    opacity: 0.6;
    margin-block-end: 2px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  pre {
    font-family: ui-monospace, monospace;
    font-size: 0.78rem;
    white-space: pre-wrap;
    word-wrap: break-word;
    margin: 0;
    background: var(--bg);
    padding: 0.4rem 0.5rem;
    border-radius: 4px;
    overflow-x: auto;
    max-height: 240px;
    overflow-y: auto;
  }
</style>

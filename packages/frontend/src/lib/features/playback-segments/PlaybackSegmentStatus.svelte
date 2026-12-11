<script lang="ts">
import AudioLinesIcon from "@lucide/svelte/icons/audio-lines"
import CheckIcon from "@lucide/svelte/icons/check"
import ClockIcon from "@lucide/svelte/icons/clock"
import DatabaseIcon from "@lucide/svelte/icons/database"
import SendIcon from "@lucide/svelte/icons/send"
import SlashIcon from "@lucide/svelte/icons/slash"
import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert"
import { getI18n } from "$lib/context"
import type { PlaybackSegmentStatus } from "./playback-segment-status"

let {
  status,
  retryAt,
  showLabel = false,
}: { status: PlaybackSegmentStatus; retryAt?: number; showLabel?: boolean } = $props()
const t = getI18n().t
const icons = {
  queued: ClockIcon,
  sent: SendIcon,
  receiving: AudioLinesIcon,
  complete: CheckIcon,
  cached: DatabaseIcon,
  failed: TriangleAlertIcon,
  cancelled: SlashIcon,
  "rate-limited": ClockIcon,
  "quota-exhausted": TriangleAlertIcon,
  authorization: TriangleAlertIcon,
}
const Icon = $derived(icons[status])
const label = $derived(t(`playbackSegments.status.${status}`))
const retryText = $derived(
  retryAt === undefined
    ? ""
    : ` · ${t("playbackSegments.retryAt")} ${new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(retryAt)}`,
)
</script>

<span class:row-status={showLabel} title={label + retryText}>
  <Icon size={24} strokeWidth={2.4} aria-hidden="true" />
  <span class={showLabel ? "status-label" : "sr-only"}>{label}{retryText}</span>
</span>

<style>
  .row-status {
    display: contents;
  }
  .status-label {
    grid-column: 2 / -1;
    font-size: 0.75rem;
    color: var(--fg-dim);
  }
</style>

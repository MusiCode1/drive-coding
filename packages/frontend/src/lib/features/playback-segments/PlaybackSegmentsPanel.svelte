<script lang="ts">
import ChevronDownIcon from "@lucide/svelte/icons/chevron-down"
import ChevronUpIcon from "@lucide/svelte/icons/chevron-up"
import ListIcon from "@lucide/svelte/icons/list"
import Volume2Icon from "@lucide/svelte/icons/volume-2"
import { getAudioPlaylist, getI18n, getSettings } from "$lib/context"
import PlaybackSegmentStatus from "./PlaybackSegmentStatus.svelte"
import { segmentStatus } from "./playback-segment-status"

const settings = getSettings()
const playlist = getAudioPlaylist()
const t = getI18n().t
const panelId = $props.id()
let expanded = $state(false)
let list = $state<HTMLOListElement>()
const items = $derived(
  settings.showPlaybackSegments ? playlist.items.filter((item) => item.display !== undefined) : [],
)
const activeId = $derived(playlist.currentSegmentId)
const summary = $derived(
  items.find(
    (item) => item.display?.progress === "receiving" || item.display?.progress === "sent",
  ) ??
    (items.length > 0 ? playlist.items[playlist.cursor] : undefined) ??
    items.at(-1),
)

$effect(() => {
  if (!list || !activeId) return
  const row = list.querySelector<HTMLElement>("[aria-current=true]")
  if (!row) return
  const viewport = list.getBoundingClientRect()
  const bounds = row.getBoundingClientRect()
  list.scrollTop +=
    Math.min(bounds.top - viewport.top, 0) + Math.max(bounds.bottom - viewport.bottom, 0)
})
</script>

{#if settings.showPlaybackSegments}
  <section class="segments" class:expanded aria-label={t("playbackSegments.title")}>
    <button
      type="button"
      class="toggle"
      onclick={() => (expanded = !expanded)}
      aria-expanded={expanded}
      aria-controls={expanded ? panelId : undefined}
    >
      {#if summary}
        <PlaybackSegmentStatus status={segmentStatus(summary)} retryAt={summary.display?.retryAt} />
      {:else}
        <ListIcon size={24} aria-hidden="true" />
      {/if}
      <span>{t("playbackSegments.title")}</span>
      {#if expanded}
        <ChevronDownIcon size={20} aria-hidden="true" />
      {:else}
        <ChevronUpIcon size={20} aria-hidden="true" />
      {/if}
    </button>

    {#if expanded}
      {#if items.length > 0}
        <ol id={panelId} bind:this={list}>
          {#each items as item (item.segmentId)}
            {@const active = item.segmentId === activeId}
            <li aria-current={active ? "true" : undefined}>
              <PlaybackSegmentStatus status={segmentStatus(item)} retryAt={item.display?.retryAt} showLabel />
              <p dir="auto">{item.display?.text || t("playbackSegments.preparing")}</p>
              {#if active && playlist.transport !== "paused" && (item.display?.progress === undefined || item.display.progress === "complete" || item.display.progress === "cached")}
                <span class="playing" title={t("playbackSegments.playing")}>
                  <Volume2Icon size={22} aria-hidden="true" />
                  <span class="sr-only">{t("playbackSegments.playing")}</span>
                </span>
              {/if}
            </li>
          {/each}
        </ol>
      {:else}
        <p id={panelId} class="empty">{t("playbackSegments.empty")}</p>
      {/if}
    {/if}
  </section>
{/if}

<style>
  .segments {
    position: absolute;
    inset-inline-end: 0.75rem;
    inset-block-end: calc(100% + 0.5rem);
    z-index: 24;
    display: flex;
    flex-direction: column;
    max-inline-size: calc(100% - 1.5rem);
    max-block-size: min(33dvh, 18rem);
    background: var(--bg-card);
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: 1rem;
    box-shadow: 0 0.25rem 1rem rgb(0 0 0 / 24%);
    overflow: hidden;
  }
  .segments.expanded {
    inline-size: 20rem;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding-inline: 0.65rem;
    min-block-size: 44px;
    flex: none;
    text-align: start;
    font-weight: 600;
    cursor: pointer;
  }
  .toggle > span {
    flex: 1;
  }
  .toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  ol {
    margin: 0;
    padding: 0;
    min-block-size: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    border-block-start: 1px solid var(--border);
  }
  li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: start;
    gap: 0.45rem 0.5rem;
    padding: 0.5rem 0.65rem;
    border-block-end: 1px solid var(--border);
  }
  li[aria-current="true"] {
    background: color-mix(in srgb, var(--accent) 12%, var(--bg-card));
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  li > p {
    grid-column: 2;
    grid-row: 1;
    margin: 0;
    min-inline-size: 0;
    overflow-wrap: anywhere;
    font-size: 0.9rem;
    line-height: 1.4;
  }
  .playing {
    grid-column: 3;
    grid-row: 1;
  }
  .empty {
    margin: 0;
    padding: 0.6rem 0.65rem;
    overflow-y: auto;
    font-size: 0.9rem;
  }
</style>

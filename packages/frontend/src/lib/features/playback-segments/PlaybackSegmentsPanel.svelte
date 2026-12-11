<script lang="ts">
import {
  observePlaybackRequests,
  type PlaybackRequestUpdate,
} from "@drive-coding/voice-kit/playback-request-observation"
import ChevronDownIcon from "@lucide/svelte/icons/chevron-down"
import ChevronUpIcon from "@lucide/svelte/icons/chevron-up"
import GripIcon from "@lucide/svelte/icons/grip-horizontal"
import ListIcon from "@lucide/svelte/icons/list"
import LocateIcon from "@lucide/svelte/icons/locate-fixed"
import MoveIcon from "@lucide/svelte/icons/move"
import Volume2Icon from "@lucide/svelte/icons/volume-2"
import { untrack } from "svelte"
import { SvelteMap } from "svelte/reactivity"
import { getAudioPlaylist, getI18n } from "$lib/context"
import { positionStyle } from "$lib/util/pad-drag"
import PlaybackSegmentStatus from "./PlaybackSegmentStatus.svelte"
import { corners, PlaybackPanelPlacement } from "./playback-panel-placement.svelte"
import { segmentStatus } from "./playback-segment-status"

const playlist = getAudioPlaylist()
const t = getI18n().t
const place = new PlaybackPanelPlacement()
const panelId = $props.id()
const updates = new SvelteMap<string, PlaybackRequestUpdate>()
let expanded = $state(false)
let following = $state(true)
let list = $state<HTMLDivElement>()
let toggle = $state<HTMLButtonElement>()
let expectedScroll = 0

const activeId = $derived(playlist.currentSegmentId)
const request = $derived(playlist.items[playlist.cursor + 1])
const current = $derived(playlist.items[playlist.cursor])
const nextStatus = $derived(request && updates.get(request.segmentId)?.progress)
const showingNext = $derived(
  nextStatus === "receiving" || nextStatus === "sent" || Boolean(activeId && nextStatus),
)
const summary = $derived((showingNext ? request : current) ?? playlist.items.at(-1))
const update = $derived(summary && updates.get(summary.segmentId))

$effect(() =>
  observePlaybackRequests(playlist.ttsRequests, (event) =>
    untrack(() => {
      if (!playlist.items.some((item) => item.segmentId === event.segmentId)) return
      const previous = updates.get(event.segmentId)
      if (!previous || previous.sequence <= event.sequence) updates.set(event.segmentId, event)
    }),
  ),
)

$effect(() => {
  const ids = new Set(playlist.items.map((item) => item.segmentId))
  untrack(() => {
    for (const id of updates.keys()) if (!ids.has(id)) updates.delete(id)
  })
})

$effect(() => {
  const element = place.element
  const parent = element?.offsetParent
  if (!element || !parent) return
  place.reclamp()
  const observer = new ResizeObserver(() => place.reclamp())
  observer.observe(element)
  observer.observe(parent)
  return () => observer.disconnect()
})

$effect(() => {
  if (!following || !list || !activeId) return
  const row = list.querySelector<HTMLElement>("[aria-current=true]")
  if (!row) return
  const viewport = list.getBoundingClientRect()
  const bounds = row.getBoundingClientRect()
  list.scrollTop +=
    Math.min(bounds.top - viewport.top, 0) + Math.max(bounds.bottom - viewport.bottom, 0)
  expectedScroll = list.scrollTop
})

function dismiss(event: KeyboardEvent) {
  if (event.key !== "Escape" || !expanded || !(event.target instanceof Node)) return
  if (!place.element?.contains(event.target)) return
  event.stopPropagation()
  expanded = false
  toggle?.focus()
}
</script>

<svelte:window onkeydown={dismiss} />

<section
  bind:this={place.element}
  class="segments"
  class:expanded
  style={positionStyle(place.position)}
  aria-label={t("playbackSegments.title")}
>
  <div class="bar">
    <div
      class="handle"
      role="presentation"
      onpointerdown={(event) => place.startDrag(event)}
      onpointermove={place.drag.onpointermove}
      onpointerup={(event) => place.finishDrag(event)}
      onpointercancel={(event) => place.finishDrag(event)}
      onlostpointercapture={(event) => place.finishDrag(event)}
    >
      <GripIcon size={16} aria-hidden="true" />
      <div class="summary" role="status" aria-atomic="true">
        {#if activeId && playlist.transport === "playing"}
          <span class="playing" title={t("playbackSegments.playing")}>
            <Volume2Icon size={22} aria-hidden="true" />
            <span class="sr-only">{t("playbackSegments.playing")}</span>
          </span>
        {/if}
        {#if summary}
          {#if showingNext}
            <span class="sr-only">{t("playbackSegments.nextRequest")}</span>
          {/if}
          <PlaybackSegmentStatus
            status={segmentStatus(summary.state, update?.progress)}
            retryAt={update?.retryAt}
          />
        {:else}
          <ListIcon size={24} aria-hidden="true" />
        {/if}
      </div>
    </div>

    {#if expanded && !following}
      <button
        type="button"
        onclick={() => {
          following = true
          list?.focus({ preventScroll: true })
        }}
        aria-label={t("playbackSegments.follow")}
        title={t("playbackSegments.follow")}
      >
        <LocateIcon size={20} aria-hidden="true" />
      </button>
    {/if}

    <label class="corner">
      <MoveIcon size={19} aria-hidden="true" />
      <select aria-label={t("playbackSegments.move")} onchange={(event) => place.chooseCorner(event)}>
        <option value="">{t("playbackSegments.move")}</option>
        {#each corners as corner}
          <option value={corner}>{t(`playbackSegments.${corner}`)}</option>
        {/each}
      </select>
    </label>

    <button
      bind:this={toggle}
      type="button"
      onclick={() => (expanded = !expanded)}
      aria-label={t("playbackSegments.title")}
      aria-expanded={expanded}
      aria-controls={panelId}
    >
      {#if expanded}
        <ChevronUpIcon size={20} aria-hidden="true" />
      {:else}
        <ChevronDownIcon size={20} aria-hidden="true" />
      {/if}
    </button>
  </div>

  <div id={panelId} class="body" hidden={!expanded}>
    {#if expanded}
      {#if playlist.items.length > 0}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need a focusable scroll region) -->
        <div
          class="list"
          role="region"
          aria-label={t("playbackSegments.title")}
          tabindex="0"
          bind:this={list}
          onscroll={() => {
            if (list && list.scrollTop !== expectedScroll) following = false
          }}
        >
          <ol>
            {#each playlist.items as item (item.segmentId)}
              {@const row = updates.get(item.segmentId)}
              {@const active = item.segmentId === activeId}
              <li aria-current={active ? "true" : undefined}>
                <PlaybackSegmentStatus
                  status={segmentStatus(item.state, row?.progress)}
                  retryAt={row?.retryAt}
                  showLabel
                />
                <p dir="auto">{row?.text || t("playbackSegments.preparing")}</p>
                {#if active && playlist.transport === "playing"}
                  <span class="playing" title={t("playbackSegments.playing")}>
                    <Volume2Icon size={22} aria-hidden="true" />
                    <span class="sr-only">{t("playbackSegments.playing")}</span>
                  </span>
                {/if}
              </li>
            {/each}
          </ol>
        </div>
      {:else}
        <p class="empty">{t("playbackSegments.empty")}</p>
      {/if}
    {/if}
  </div>
</section>

<style>
  .segments {
    position: absolute;
    inset-inline-end: 0;
    inset-block-start: 0;
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    max-inline-size: 100%;
    max-block-size: min(100%, max(92px, 33.333%));
    background: var(--bg-card);
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: 0.9rem;
    box-shadow: 0 0.35rem 1rem rgb(0 0 0 / 24%);
    overflow: hidden;
  }
  .segments.expanded {
    inline-size: 320px;
  }
  .bar, .handle, .summary {
    display: flex;
    align-items: center;
  }
  .bar {
    min-block-size: 46px;
    flex: none;
  }
  .handle {
    align-self: stretch;
    flex: 1;
    gap: 0.6rem;
    min-inline-size: 76px;
    padding-inline: 0.65rem;
    touch-action: none;
    cursor: grab;
    user-select: none;
  }
  .handle:active {
    cursor: grabbing;
  }
  .summary {
    gap: 0.35rem;
  }
  .corner {
    position: relative;
    display: grid;
    place-items: center;
    block-size: 44px;
    inline-size: 44px;
    flex: none;
  }
  select {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    cursor: pointer;
    appearance: none;
    color: transparent;
    background: transparent;
    border: 0;
  }
  select option {
    color: var(--fg);
    background: var(--bg-card);
  }
  button {
    display: grid;
    place-items: center;
    min-inline-size: 44px;
    min-block-size: 44px;
    flex: none;
    cursor: pointer;
  }
  :is(button, select, .list):focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .body:not([hidden]) {
    display: flex;
    flex-direction: column;
    min-block-size: 0;
    border-block-start: 1px solid var(--border);
  }
  .list {
    min-block-size: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: start;
    gap: 0.4rem 0.5rem;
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
    text-align: start;
  }
  .playing {
    color: var(--accent);
  }
  li .playing {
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

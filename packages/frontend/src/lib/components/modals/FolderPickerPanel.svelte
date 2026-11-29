<script lang="ts">
import FolderIcon from "@lucide/svelte/icons/folder"
import ArrowUpIcon from "@lucide/svelte/icons/arrow-up"
import XIcon from "@lucide/svelte/icons/x"
import type { FsEntry } from "$lib/adapters/fs-browse"

let {
  title,
  closeLabel,
  onClose,
  breadcrumbs,
  entries,
  currentPath,
  loading,
  error,
  showHidden,
  canGoUp,
  labels,
  onToggleHidden,
  onNavigateDepth,
  onNavigateUp,
  onNavigateTo,
  onPick,
}: {
  title: string
  closeLabel: string
  onClose: () => void
  breadcrumbs: string[]
  entries: FsEntry[]
  currentPath: string
  loading: boolean
  error: string | null
  showHidden: boolean
  canGoUp: boolean
  labels: {
    loading: string
    error: string
    showHidden: string
    pick: string
  }
  onToggleHidden: () => void
  onNavigateDepth: (index: number) => void
  onNavigateUp: () => void
  onNavigateTo: (name: string) => void
  onPick: () => void
} = $props()
</script>

<div
  class="w-full max-w-lg rounded-2xl flex flex-col overflow-hidden"
  style="background:var(--bg-elev); border:1px solid var(--border); max-height:80dvh"
>
  <div class="flex items-center justify-between px-4 py-3 border-b shrink-0" style="border-color:var(--border)">
    <h2 class="text-lg font-semibold">{title}</h2>
    <button type="button" class="size-8 grid place-items-center rounded-lg" style="color:var(--fg-dim)" aria-label={closeLabel} onclick={onClose}>
      <XIcon size={16} strokeWidth={2} />
    </button>
  </div>
  <div
    class="mx-4 my-2 px-3 py-2 rounded-lg font-mono text-xs overflow-x-auto whitespace-nowrap shrink-0"
    style="background:var(--bg-card); color:var(--fg-dim)"
    dir="ltr"
  >
    {#each breadcrumbs as crumb, i}
      <button
        type="button"
        class="hover:underline inline"
        style="color:var(--accent-hi)"
        onclick={() => onNavigateDepth(i)}
      >{crumb}</button>
      {#if i < breadcrumbs.length - 1}
        <span class="opacity-40 mx-1">/</span>
      {/if}
    {/each}
  </div>

  <label class="mx-4 mb-1 flex items-center gap-2 text-xs shrink-0" style="color:var(--fg-dim)">
    <input type="checkbox" checked={showHidden} onchange={onToggleHidden} class="cursor-pointer" />
    {labels.showHidden}
  </label>

  <div class="flex-1 overflow-y-auto chat-scroll px-4 pb-2 flex flex-col gap-1.5" dir="ltr">
    {#if loading}
      <div class="text-center py-8 opacity-50 text-sm">{labels.loading}</div>
    {:else if error}
      <div class="text-center py-4 text-sm" style="color:var(--recording)">{labels.error}: {error}</div>
    {:else}
      {#if canGoUp}
        <button
          class="flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm text-start"
          style="background:var(--bg-card); color:var(--fg-muted)"
          onclick={onNavigateUp}
        >
          <ArrowUpIcon size={16} strokeWidth={2} />
          ..
        </button>
      {/if}
      {#each entries as entry (entry.name)}
        <button
          class="flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm text-start"
          style="background:var(--bg-card)"
          onclick={() => onNavigateTo(entry.name)}
        >
          <FolderIcon size={16} strokeWidth={1.5} style="color:var(--accent)" />
          {entry.name}
        </button>
      {/each}
    {/if}
  </div>

  <div
    class="px-4 py-3 border-t flex items-center justify-between gap-3 shrink-0"
    style="border-color:var(--border); background:var(--bg-elev)"
  >
    <span class="text-xs truncate" style="color:var(--fg-muted)" dir="ltr">{currentPath}</span>
    <button
      class="px-5 py-2.5 rounded-xl text-sm font-semibold text-white shrink-0"
      style="background:var(--accent)"
      onclick={onPick}
    >
      {labels.pick}
    </button>
  </div>
</div>
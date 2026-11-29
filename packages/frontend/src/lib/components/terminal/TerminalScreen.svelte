<script lang="ts">
/**
 * TerminalScreen — xterm host + metadata chrome for standalone PTY tab.
 */
import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left"
import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle"
import { untrack } from "svelte"
import { getI18n } from "$lib/context"
import type { TerminalPageVM } from "$lib/view-models/terminal-page.svelte"

const t = getI18n().t

let {
  vm,
  backHref,
}: {
  vm: TerminalPageVM
  backHref: string
} = $props()

let hostEl = $state<HTMLDivElement | null>(null)

const showHost = $derived(vm.phase === "connecting" || vm.phase === "busy" || vm.phase === "attached")

$effect(() => {
  const el = hostEl
  if (!el) return
  untrack(() => vm.bindMount(el))
})
</script>

<header
  class="flex flex-wrap items-center gap-3 px-3 py-2 border-b shrink-0"
  style="border-color:var(--border); background:var(--bg-elevated)"
>
  <a
    href={backHref}
    class="inline-flex items-center gap-1.5 text-[13px] rounded-lg px-2 py-1 border"
    style="border-color:var(--border); color:var(--accent)"
  >
    <ArrowLeftIcon size={16} />
    {t("terminal.page.backToChat")}
  </a>
  {#if vm.descriptor}
    <div class="flex flex-col text-[12px] min-w-0" dir="ltr">
      <span class="truncate font-mono opacity-80">{vm.descriptor.machine}</span>
      <span class="truncate font-mono">{vm.descriptor.cwd}</span>
    </div>
  {/if}
  <div class="ms-auto flex items-center gap-2">
    {#if vm.phase === "attached"}
      <button
        type="button"
        class="text-[12px] px-2.5 py-1.5 rounded-lg border disabled:opacity-50"
        style="border-color:var(--border); color:var(--recording)"
        disabled={vm.ending}
        onclick={() => void vm.endShell()}
      >
        {t("terminal.page.end")}
      </button>
    {/if}
  </div>
</header>

<main class="relative flex flex-col flex-1 min-h-0">
  {#if vm.phase === "loading"}
    <div class="flex flex-1 items-center justify-center gap-2 text-[13px] opacity-70">
      <LoaderCircleIcon class="animate-spin" size={18} />
      {t("terminal.page.loading")}
    </div>
  {:else if vm.phase === "connecting" || vm.phase === "busy"}
    <div class="absolute inset-x-0 top-2 z-10 flex justify-center gap-2 text-[12px] opacity-70 pointer-events-none">
      <LoaderCircleIcon class="animate-spin" size={16} />
      {t(vm.phase === "busy" ? "terminal.page.busy" : "terminal.page.loading")}
    </div>
  {:else if vm.phase === "available" || vm.phase === "ended"}
    <div class="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <p class="text-[14px] opacity-80">{t(vm.phase === "ended" ? "terminal.page.ended" : "terminal.page.available")}</p>
      <button
        type="button"
        class="text-[13px] px-4 py-2 rounded-lg border font-medium"
        style="border-color:var(--border); color:var(--accent)"
        onclick={() => void vm.openShell()}
      >
        {t("terminal.page.openShell")}
      </button>
    </div>
  {:else if vm.phase === "error" || vm.phase === "auth-expired" || vm.phase === "busy-timeout"}
    <div class="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
      <p class="text-[14px]" style="color:var(--recording)">
        {#if vm.phase === "auth-expired"}
          {t("terminal.page.authExpired")}
        {:else if vm.phase === "busy-timeout"}
          {t("terminal.page.busy")}
        {:else}
          {vm.error ?? t("terminal.page.error")}
        {/if}
      </p>
      <button
        type="button"
        class="text-[13px] px-3 py-1.5 rounded-lg border"
        style="border-color:var(--border)"
        onclick={() => void vm.bootstrap()}
      >
        {t("terminal.page.retry")}
      </button>
    </div>
  {/if}
  <div
    bind:this={hostEl}
    class="terminal-host flex-1 min-h-0 w-full overflow-hidden"
    class:hidden={!showHost}
    style="background:#0a0a0a"
  ></div>
</main>

<style>
  .terminal-host :global(.xterm) {
    height: 100%;
    padding: 0.25rem;
  }
  .terminal-host :global(.xterm-viewport) {
    overflow-y: auto;
  }
</style>

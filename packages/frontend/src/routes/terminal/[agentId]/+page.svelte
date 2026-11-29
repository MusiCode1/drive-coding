<script lang="ts">
/**
 * /terminal/[agentId] — standalone interactive shell tab (slice standalone-terminal).
 */
import { onDestroy } from "svelte"
import { page } from "$app/state"
import { env } from "$env/dynamic/public"
import { safeChatBackHref } from "$lib/actions/terminal-nav"
import TerminalScreen from "$lib/components/terminal/TerminalScreen.svelte"
import { getI18n } from "$lib/context"
import { TerminalPageVM } from "$lib/view-models/terminal-page.svelte"

const i18n = getI18n()
const baseTitle = env.PUBLIC_APP_TITLE || "Drive Coding"

const agentId = $derived(page.params.agentId ?? "")
const autoOpen = $derived(page.url.searchParams.get("open") === "1")
const backFromQuery = $derived(page.url.searchParams.get("back"))

const backHref = $derived(safeChatBackHref(backFromQuery))

let vm = $state<TerminalPageVM | null>(null)

$effect(() => {
  const id = agentId
  if (!id) return
  vm?.dispose()
  vm = new TerminalPageVM(id, autoOpen)
  void vm.bootstrap()
})

onDestroy(() => {
  vm?.dispose()
})
</script>

<svelte:head>
  <title>{baseTitle} • {i18n.t("appTitle.terminal")}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
</svelte:head>

<div class="terminal-page flex flex-col fixed inset-0" style="background:var(--bg)">
  {#if vm}
    <TerminalScreen {vm} {backHref} />
  {/if}
</div>
<script lang="ts">
/**
 * SessionTerminalLinks — open standalone PTY tab from the session menu.
 */
import ExternalLinkIcon from "@lucide/svelte/icons/external-link"
import TerminalIcon from "@lucide/svelte/icons/terminal"
import { chatBackPath, openTerminalInNewTab, terminalPageHref } from "$lib/actions/terminal-nav"
import { getI18n, getSession, getSettings } from "$lib/context"

const t = getI18n().t
const session = getSession()
const settings = getSettings()

const backPath = $derived(
  chatBackPath({
    cliKind: session.cliKind,
    sessionId: session.sessionId,
    settings,
  }),
)

function href(autoOpen: boolean) {
  const id = session.agentId
  if (!id) return null
  return terminalPageHref(id, { autoOpen, back: backPath })
}

function onOpenHere() {
  const h = href(true)
  if (h) window.location.assign(h)
}

function onOpenTab() {
  const h = href(true)
  if (h) openTerminalInNewTab(h)
}
</script>

{#if session.agentId && session.status === "connected"}
  <div class="flex flex-col gap-1.5 shrink-0">
    <div class="text-[11px] font-semibold uppercase tracking-wider px-1" style="color:var(--fg-dim)">
      {t("terminal.menu.section")}
    </div>
    <div class="grid grid-cols-1 gap-2">
      <button
        type="button"
        class="flex items-center justify-center gap-2 px-2.5 py-2 rounded-lg text-[13px] border"
        style="border-color:var(--border); color:var(--fg)"
        onclick={onOpenTab}
      >
        <ExternalLinkIcon size={16} strokeWidth={1.75} />
        {t("terminal.menu.openTab")}
      </button>
      <button
        type="button"
        class="flex items-center justify-center gap-2 px-2.5 py-2 rounded-lg text-[13px] border"
        style="border-color:var(--border); color:var(--accent)"
        onclick={onOpenHere}
      >
        <TerminalIcon size={16} strokeWidth={1.75} />
        {t("terminal.menu.openHere")}
      </button>
    </div>
  </div>
{/if}
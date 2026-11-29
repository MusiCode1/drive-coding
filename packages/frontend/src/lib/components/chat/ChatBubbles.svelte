<script lang="ts">
/**
 * ChatBubbles — רשימת בועות שיחה עם windowing (virtua).
 *
 * ─── redesign-2 (אביגיל #2 — scroll ownership) ───
 * הוסר: bind:this={chatEl}, let chatEl, overflow-y:auto, $effect של auto-scroll.
 * ה-scroll עבר ל-AppShell (חוק זהב #4 — ה-$effect חי ב-component שמחזיק את ה-DOM node).
 *
 * הקומפוננטה הזאת היא כעת content בלבד (לא scroll container).
 * עיצוב הבועות = redesign-5 (לא כאן).
 *
 * ─── slice chat-virtualization (Commit 1) ───
 * החלפת {#each} ב-<Virtualizer scrollRef={bridge.scrollEl}>.
 * gap-5 עבר ל-pb-5 פר-item (נמדד כחלק מגובה ה-item).
 * The virtualizer's start margin includes the scroll padding and history edge.
 * {#if chatScroll.scrollEl} מונע mount לפני שה-scrollEl קיים.
 */
import { Virtualizer, type VirtualizerHandle } from "virtua/svelte"
import { getChatScroll, getI18n, getSession, getSettings } from "$lib/context"
import BubbleRenderer from "./BubbleRenderer.svelte"
import ActivityGroupBubble from "./bubbles/ActivityGroupBubble.svelte"
import { groupActivityRuns } from "./bubbles/activity-groups"
import ElicitationDialog from "./ElicitationDialog.svelte"
import HistoryEdge from "./HistoryEdge.svelte"
import { HISTORY_START_MARGIN } from "./history-edge"
import { createHistoryScroll } from "./history-scroll"
import PermissionRequestBlock from "./PermissionRequestBlock.svelte"
import PlanChecklist from "./PlanChecklist.svelte"
import StatusBubble from "./StatusBubble.svelte"

const session = getSession()
const settings = getSettings()
const t = getI18n().t
const chatScroll = getChatScroll()

const items = $derived(groupActivityRuns(session.renderBubbles, settings.compactActivity))

let handle = $state<VirtualizerHandle | undefined>(undefined)
const historyScroll = createHistoryScroll(
  () => items,
  () => chatScroll.scrollEl,
  () => handle,
)

// פרסם handle ל-bridge — ChatBubbles הוא owner ה-Virtualizer
$effect(() => {
  chatScroll.handle = handle ?? null
  return session.history.observeOlder(historyScroll)
})
</script>

<HistoryEdge history={session.history} hasBubbles={session.renderBubbles.length > 0} />
{#if chatScroll.scrollEl}
  <Virtualizer
    bind:this={handle}
    scrollRef={chatScroll.scrollEl}
    data={items}
    getKey={(it) => it.key}
    startMargin={HISTORY_START_MARGIN}
    shift={session.history.shiftNext}
  >
    {#snippet children(item)}
      <div class="pb-5">
        {#if item.kind === "single"}
          <BubbleRenderer bubble={item.bubble} />
        {:else}
          <ActivityGroupBubble
            bubbles={item.bubbles}
            allBubbles={session.renderBubbles}
            open={historyScroll.isOpen(item.key)}
            onToggle={(open) => historyScroll.setOpen(item.key, open)}
          />
        {/if}
      </div>
    {/snippet}
  </Virtualizer>
{/if}
<PlanChecklist />
<StatusBubble />
<!-- slice-permission-ui-basic: inline, אחרי ה-Virtualizer (לא בתוך ה-snippet המווירטואל) -->
{#if session.pendingPermission}
  <PermissionRequestBlock
    params={session.pendingPermission.params}
    onResolve={(optionId) => session.resolvePermission(optionId)}
    onCancel={() => session.cancelPermission()}
  />
{/if}
<!-- slice-elicitation-ui: אותו מקום כמו PermissionRequestBlock — inline, אחרי ה-Virtualizer -->
<!-- {#key} → כל בקשה חדשה/supersede מקבלת instance טרי עם אתחול-ערכים סינכרוני (calev NO-GO r2 fix) -->
{#if session.pendingElicitation}
  {#key session.pendingElicitation}
    <ElicitationDialog
      params={session.pendingElicitation.params}
      onResolve={(content) => session.resolveElicitation(content)}
      onDecline={() => session.cancelElicitation("decline")}
      onCancel={() => session.cancelElicitation("cancel")}
    />
  {/key}
{/if}
{#if session.renderBubbles.length === 0}
  <div class="empty">{t("chat.empty")}</div>
{/if}

<style>
  .empty {
    color: var(--muted);
    text-align: center;
    margin: auto;
    font-size: 0.9rem;
  }
</style>

<script lang="ts">
/**
 * ActiveProcessesPanel — ווידג'ט "תהליכים פעילים" בטופס החיבור.
 */
import type { AgentPublic, MachineStats } from "@drive-coding/core"
import { reconnectState } from "$lib/adapters/reconnect-state"
import { getMachineStats } from "$lib/adapters/system-api"
import ActiveAgentRow from "$lib/components/connect/ActiveAgentRow.svelte"
import BackendProcessMetricsBar from "$lib/components/connect/BackendProcessMetricsBar.svelte"
import MachineStatsBar from "./MachineStatsBar.svelte"
import { getActiveAgents, getI18n, getSettings } from "$lib/context"
import { isPageHidden } from "$lib/util/page-visibility.svelte"
import { resizeDrag } from "$lib/util/resize-drag"
import { ProcessDiagVM } from "$lib/view-models/process-diag-vm.svelte"

interface Props {
  onReconnect: (agent: AgentPublic) => void
}

const { onReconnect }: Props = $props()

const activeAgents = getActiveAgents()
const i18n = getI18n()
const t = i18n.t
const settings = getSettings()

const POLL_MS = 12_000
const processDiag = new ProcessDiagVM()

let dragHeight = $state<number | null>(null)
let handleEl = $state<HTMLDivElement | null>(null)

let confirmingId = $state<string | null>(null)
let confirmTimer = $state<ReturnType<typeof setTimeout> | null>(null)
let takeoverConfirmingId = $state<string | null>(null)
let takeoverConfirmTimer = $state<ReturnType<typeof setTimeout> | null>(null)

let machine = $state<MachineStats | null>(null)

function refreshMachine() {
  getMachineStats()
    .then((m) => {
      machine = m
    })
    .catch(() => {})
}

function cancelKillConfirm() {
  if (confirmTimer !== null) {
    clearTimeout(confirmTimer)
    confirmTimer = null
  }
  confirmingId = null
}

function handleKill(id: string) {
  if (confirmingId === id) {
    cancelKillConfirm()
    void activeAgents.kill(id)
  } else {
    if (confirmTimer !== null) clearTimeout(confirmTimer)
    confirmingId = id
    confirmTimer = setTimeout(cancelKillConfirm, 3000)
  }
}

function cancelTakeoverConfirm() {
  if (takeoverConfirmTimer !== null) {
    clearTimeout(takeoverConfirmTimer)
    takeoverConfirmTimer = null
  }
  takeoverConfirmingId = null
}

function handleReconnectClick(agent: AgentPublic) {
  const state = reconnectState(agent)
  if (state === "disabled") return
  if (state === "reconnect") {
    onReconnect(agent)
    return
  }
  if (takeoverConfirmingId === agent.id) {
    cancelTakeoverConfirm()
    onReconnect(agent)
  } else {
    if (takeoverConfirmTimer !== null) clearTimeout(takeoverConfirmTimer)
    takeoverConfirmingId = agent.id
    takeoverConfirmTimer = setTimeout(cancelTakeoverConfirm, 3000)
  }
}

$effect(() => {
  void refreshMachine()
  const stopDiag = processDiag.attachPolling(POLL_MS)
  const interval = setInterval(() => {
    if (isPageHidden()) return
    void activeAgents.refresh()
    void refreshMachine()
  }, POLL_MS)
  return () => {
    clearInterval(interval)
    stopDiag()
  }
})

function refreshAll() {
  void activeAgents.refresh()
  void refreshMachine()
  void processDiag.refresh()
}
</script>

<section class="active-panel">
  <div class="panel-header">
    <span class="panel-title">
      {t("connect.agents.title")}{activeAgents.agents.length > 0 ? ` (${activeAgents.agents.length})` : ""}
    </span>
    <button
      type="button"
      class="refresh-btn"
      disabled={activeAgents.loading || processDiag.loading}
      onclick={refreshAll}
      title={t("connect.agents.refresh")}
      aria-label={t("connect.agents.refresh")}
    >
      ↺
    </button>
  </div>

  <MachineStatsBar stats={machine} />
  <BackendProcessMetricsBar diag={processDiag.diag} refreshFailed={processDiag.refreshFailed} pollIntervalMs={POLL_MS} />

  {#if activeAgents.agents.length === 0}
    <div class="empty-state">
      {t("connect.agents.empty")}
    </div>
  {:else}
    <ul
      class="agent-list chat-scroll"
      style="max-height: {dragHeight ?? settings.activePanelHeight}px"
    >
      {#each activeAgents.grouped as group (group.root.id)}
        <ActiveAgentRow
          agent={group.root}
          childCount={group.children.length}
          processBlock={processDiag.byAgentId.get(group.root.id)}
          {confirmingId}
          {takeoverConfirmingId}
          onReconnectClick={handleReconnectClick}
          onKill={handleKill}
          onCancelKill={cancelKillConfirm}
          onCancelTakeover={cancelTakeoverConfirm}
        />
        {#if group.children.length > 0}
          <ul class="agent-children" aria-label={t("connect.agents.subAgentsOf")}>
            {#each group.children as child (child.id)}
              <ActiveAgentRow
                agent={child}
                childCount={0}
                processBlock={processDiag.byAgentId.get(child.id)}
                {confirmingId}
                {takeoverConfirmingId}
                onReconnectClick={handleReconnectClick}
                onKill={handleKill}
                onCancelKill={cancelKillConfirm}
                onCancelTakeover={cancelTakeoverConfirm}
              />
            {/each}
          </ul>
        {/if}
      {/each}
    </ul>
    <div
      class="resize-handle"
      bind:this={handleEl}
      use:resizeDrag={{
        getStart: () => settings.activePanelHeight,
        onMove: (px) => {
          dragHeight = px
          handleEl?.scrollIntoView({ block: "nearest" })
        },
        onEnd: (px) => {
          settings.setActivePanelHeight(px)
          dragHeight = null
        },
      }}
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("connect.panel.resizeHandle")}
    ></div>
  {/if}
</section>

<style>
  .active-panel {
    margin-bottom: 1.5rem;
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
  }

  .panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.6rem 0.9rem;
    border-bottom: 1px solid var(--border);
  }

  .panel-title {
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--fg-dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .refresh-btn {
    padding: 0.2rem 0.5rem;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--fg-dim);
    font-size: 1rem;
    cursor: pointer;
    line-height: 1;
    transition: color 0.15s, border-color 0.15s;
    margin-top: 0;
  }

  .refresh-btn:hover:not(:disabled) {
    color: var(--fg);
    border-color: var(--accent);
  }

  .refresh-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .empty-state {
    padding: 0.8rem 0.9rem;
    font-size: 0.85rem;
    color: var(--fg-dim);
  }

  .agent-list {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    --tree-elbow-y: 1.4rem;
    --tree-indent: 2.25rem;
    --tree-row-pad: 0.9rem;
    --tree-spine-x: calc(var(--tree-row-pad) + 0.25rem);
  }

  .agent-children {
    list-style: none;
    margin: 0;
    padding: 0;
    padding-inline-start: calc(var(--tree-indent) - var(--tree-row-pad));
  }

  .agent-children > :global(.agent-row) {
    position: relative;
  }

  .agent-children > :global(.agent-row::before) {
    content: "";
    position: absolute;
    inset-inline-start: calc(var(--tree-spine-x) - var(--tree-indent) + var(--tree-row-pad));
    top: 0;
    bottom: 0;
    border-inline-start: 1px solid var(--border-str);
  }

  .agent-children > :global(.agent-row:last-child::before) {
    bottom: calc(100% - var(--tree-elbow-y));
  }

  .agent-children > :global(.agent-row::after) {
    content: "";
    position: absolute;
    inset-inline-start: calc(var(--tree-spine-x) - var(--tree-indent) + var(--tree-row-pad));
    top: var(--tree-elbow-y);
    width: calc(var(--tree-indent) - var(--tree-spine-x));
    border-top: 1px solid var(--border-str);
  }

  :global(.agent-row.has-children) {
    position: relative;
  }

  :global(.agent-row.has-children::before) {
    content: "";
    position: absolute;
    inset-inline-start: var(--tree-spine-x);
    top: var(--tree-elbow-y);
    bottom: 0;
    border-inline-start: 1px solid var(--border-str);
  }

  .agent-list > :global(.agent-row:not(:first-child)) {
    border-top: 1px solid var(--border);
  }

  .resize-handle {
    height: 10px;
    cursor: ns-resize;
    touch-action: none;
    position: relative;
  }

  .resize-handle::after {
    content: "";
    position: absolute;
    inset-inline: 40%;
    top: 50%;
    height: 3px;
    transform: translateY(-50%);
    border-radius: 2px;
    background: var(--border-str);
    transition: background 0.15s;
  }

  .resize-handle:hover::after,
  .resize-handle:active::after {
    background: var(--accent);
  }
</style>
<script lang="ts">
import type { AgentProcessBlock, AgentPublic } from "@drive-coding/core"
import PlugIcon from "@lucide/svelte/icons/plug"
import Trash2Icon from "@lucide/svelte/icons/trash-2"
import { Popover } from "bits-ui"
import { hasConnectionRing, reconnectState } from "$lib/adapters/reconnect-state"
import CliBadge from "$lib/components/ui/CliBadge.svelte"
import { getCliAvailability, getI18n } from "$lib/context"
import { agentStatusColor, formatAgentCreatedAt } from "$lib/util/active-agent-row"
import { formatRelativeTime } from "$lib/util/formatting"
import { basename } from "$lib/util/path"
import AgentProcessMetrics from "./AgentProcessMetrics.svelte"

interface Props {
  agent: AgentPublic
  childCount: number
  processBlock: AgentProcessBlock | undefined
  confirmingId: string | null
  takeoverConfirmingId: string | null
  onReconnectClick: (agent: AgentPublic) => void
  onKill: (id: string) => void
  onCancelKill: () => void
  onCancelTakeover: () => void
}

const props: Props = $props()

const i18n = getI18n()
const t = i18n.t
const cliAvailability = getCliAvailability()

function connectionTitle(a: AgentPublic): string {
  return hasConnectionRing(a) ? t("connect.agents.connected") : t("connect.agents.disconnected")
}

function reconnectTitle(a: AgentPublic): string {
  const state = reconnectState(a)
  if (state === "disabled") return t("connect.agents.noSession")
  if (state === "takeover") {
    return props.takeoverConfirmingId === a.id
      ? t("connect.agents.takeOverConfirm")
      : t("connect.agents.takeOver")
  }
  return t("connect.agents.reconnect")
}

</script>

<li class="agent-row" class:has-children={props.childCount > 0}>
  <div class="agent-top">
    <div class="agent-info">
      <span
        class="status-dot"
        class:attached={hasConnectionRing(props.agent)}
        style="background:{agentStatusColor(props.agent.status)}"
        title={connectionTitle(props.agent)}
        aria-label={connectionTitle(props.agent)}
      ></span>
      <CliBadge
        id={props.agent.cliKind}
        displayName={cliAvailability.details[props.agent.cliKind]?.displayName}
        logo={cliAvailability.details[props.agent.cliKind]?.logo}
        variant="badge"
      />
      {#if props.agent.roleLabel}
        <span class="role-label" title={props.agent.roleLabel}><bdi>{props.agent.roleLabel}</bdi></span>
      {/if}
      {#if props.agent.openedByEmail}
        <span class="opened-by" title={t("connect.agents.openedBy")}><bdi>{props.agent.openedByEmail}</bdi></span>
      {/if}
      <span class="folder-name" title={props.agent.cwd}><bdi>{basename(props.agent.cwd)}</bdi></span>
      {#if (props.agent.connectionCount ?? 0) >= 2}
        <span class="meta-sep">·</span>
        <span class="watcher-count" title={t("connect.agents.watcherCount")}>
          {props.agent.connectionCount} {t("connect.agents.watcherCount")}
        </span>
      {/if}
      {#if props.childCount > 0}
        <span class="meta-sep">·</span>
        <span class="child-count" title={t("connect.agents.childCount")}>
          {props.childCount} {t("connect.agents.childCount")}
        </span>
      {/if}
      {#if props.agent.title}
        <span class="meta-sep">·</span>
        <span class="session-title" title={props.agent.title}><bdi>{props.agent.title}</bdi></span>
      {/if}
      {#if props.agent.busy}
        <span class="meta-sep">·</span>
        <span class="busy-indicator" aria-label={t("connect.agents.working")}>
          <span class="busy-dot"></span>
          <span class="busy-label">{t("connect.agents.working")}</span>
        </span>
      {/if}
      {#if props.agent.lastMessageAt != null}
        <span class="meta-sep">·</span>
        <span class="last-msg" title={t("connect.agents.lastMessage")}>
          {formatRelativeTime(props.agent.lastMessageAt, i18n.locale)}
        </span>
      {/if}
    </div>

    <div class="agent-actions">
      <Popover.Root
        open={props.takeoverConfirmingId === props.agent.id}
        onOpenChange={(next) => {
          if (!next && props.takeoverConfirmingId === props.agent.id) props.onCancelTakeover()
        }}
      >
        <Popover.Trigger>
          {#snippet child({ props: trigger })}
            <button
              {...trigger}
              type="button"
              class="action-btn icon-btn reconnect-btn"
              class:confirming={props.takeoverConfirmingId === props.agent.id}
              disabled={reconnectState(props.agent) === "disabled"}
              onclick={() => props.onReconnectClick(props.agent)}
              title={reconnectTitle(props.agent)}
              aria-label={reconnectTitle(props.agent)}
            >
              <PlugIcon size={16} strokeWidth={1.75} />
            </button>
          {/snippet}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            sideOffset={5}
            trapFocus={false}
            dir={i18n.dir}
            class="takeover-confirm-tip"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <span role="status">{t("connect.agents.takeOverConfirm")}</span>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <Popover.Root
        open={props.confirmingId === props.agent.id}
        onOpenChange={(next) => {
          if (!next && props.confirmingId === props.agent.id) props.onCancelKill()
        }}
      >
        <Popover.Trigger>
          {#snippet child({ props: trigger })}
            <button
              {...trigger}
              type="button"
              class="action-btn icon-btn kill-btn"
              class:confirming={props.confirmingId === props.agent.id}
              onclick={() => props.onKill(props.agent.id)}
              title={props.confirmingId === props.agent.id ? t("connect.agents.killConfirm") : t("connect.agents.kill")}
              aria-label={props.confirmingId === props.agent.id ? t("connect.agents.killConfirm") : t("connect.agents.kill")}
            >
              <Trash2Icon size={16} strokeWidth={1.75} />
            </button>
          {/snippet}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            sideOffset={5}
            trapFocus={false}
            dir={i18n.dir}
            class="kill-confirm-tip"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <span role="status">{t("connect.agents.killConfirm")}</span>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  </div>

  <div class="agent-meta">
    <span class="cwd-full" title={props.agent.cwd}><bdi>{props.agent.cwd}</bdi></span>
    <span class="meta-right">
      {#if props.agent.acpSessionId}
        <span class="session-id">{props.agent.acpSessionId.slice(0, 8)}</span>
        <span class="meta-sep">·</span>
      {/if}
      <span class="created-at">{formatAgentCreatedAt(props.agent.createdAt)}</span>
      {#if props.agent.pid}
        <span class="meta-sep">·</span>
        <span class="pid">pid: {props.agent.pid}</span>
      {/if}
    </span>
  </div>

  <AgentProcessMetrics block={props.processBlock} />
</li>

<style>
  .agent-row {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.35rem;
    padding: 0.55rem 0.9rem;
  }

  .agent-top {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .agent-info {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem;
    flex: 1;
    min-width: 0;
    font-size: 0.82rem;
  }

  .agent-meta {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.72rem;
    color: var(--fg-dim);
    min-width: 0;
  }

  .meta-right {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 0.4rem;
  }

  .meta-sep {
    color: var(--fg-dim);
    opacity: 0.5;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .status-dot.attached {
    box-shadow:
      0 0 0 2px var(--bg-elev),
      0 0 0 4px var(--accent);
  }

  .folder-name {
    color: var(--fg);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 0 1 auto;
    min-width: 0;
  }

  .role-label,
  .opened-by {
    color: var(--fg-dim);
    font-size: 0.78rem;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .session-title {
    color: var(--fg-dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1 1 auto;
    min-width: 0;
  }

  .cwd-full {
    display: block;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
    font-size: 0.72rem;
    color: var(--fg-dim);
  }

  .cwd-full > :global(bdi) {
    direction: ltr;
  }

  .session-id,
  .last-msg,
  .created-at,
  .pid {
    direction: ltr;
  }

  .agent-actions {
    display: flex;
    gap: 0.3rem;
    flex-shrink: 0;
  }

  .action-btn {
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: transparent;
    font-size: 0.78rem;
    cursor: pointer;
    color: var(--fg-dim);
    transition: color 0.15s, border-color 0.15s, background 0.15s;
    margin-top: 0;
    white-space: nowrap;
  }

  .action-btn:hover:not(:disabled) {
    color: var(--fg);
    border-color: var(--accent);
  }

  .action-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.3rem;
  }

  .reconnect-btn.confirming {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    border-color: var(--accent);
    color: var(--accent);
    font-weight: 600;
  }

  .kill-btn {
    color: var(--recording);
    border-color: rgba(255, 79, 79, 0.3);
  }

  .kill-btn:hover:not(:disabled) {
    background: rgba(255, 79, 79, 0.1);
    border-color: var(--recording);
    color: var(--recording);
  }

  .kill-btn.confirming {
    background: rgba(255, 79, 79, 0.15);
    border-color: var(--recording);
    color: var(--recording);
    font-weight: 600;
  }

  .busy-indicator {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--accent);
  }

  .busy-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
    animation: busy-pulse 1s ease-in-out infinite;
    flex-shrink: 0;
  }

  .busy-label {
    font-size: 0.72rem;
    font-weight: 500;
  }

  @keyframes busy-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.4;
      transform: scale(0.75);
    }
  }

  :global(.takeover-confirm-tip) {
    background: var(--accent);
    color: #fff;
    font-size: 0.72rem;
    font-weight: 600;
    white-space: nowrap;
    padding: 0.2rem 0.45rem;
    border-radius: 5px;
    z-index: 50;
    pointer-events: none;
    animation: tip-pop 0.12s ease-out both;
  }

  :global(.kill-confirm-tip) {
    background: rgba(200, 40, 40, 0.88);
    color: #fff;
    font-size: 0.72rem;
    font-weight: 600;
    white-space: nowrap;
    padding: 0.2rem 0.45rem;
    border-radius: 5px;
    z-index: 50;
    pointer-events: none;
    animation: tip-pop 0.12s ease-out both;
  }

  @keyframes -global-tip-pop {
    from {
      opacity: 0;
      transform: scale(0.85) translateY(3px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }
</style>

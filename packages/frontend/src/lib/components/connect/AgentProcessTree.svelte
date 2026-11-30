<script lang="ts">
import type { ProcessRow } from "@drive-coding/core"
import { getI18n } from "$lib/context"
import { buildProcessTree, displayCpuMetric, displayRssMetric, type ProcessTreeNode } from "$lib/util/process-diag-display"

interface Props {
  processes: ProcessRow[]
}

const { processes }: Props = $props()

const i18n = getI18n()
const t = i18n.t

const tree = $derived(buildProcessTree(processes))

function metricLabel(kind: ReturnType<typeof displayCpuMetric>): string {
  if (kind.kind === "warming") return t("processMetrics.warming")
  if (kind.kind === "unavailable") {
    return kind.reasonKey ? t(kind.reasonKey) : t("processMetrics.unavailable")
  }
  return kind.text
}
</script>

{#snippet treeNode(node: ProcessTreeNode, depth: number)}
  <li class="tree-row" style:--depth={depth} data-testid="process-tree-node">
    <span class="pid">pid {node.row.pid}</span>
    <span class="sep">·</span>
    <span class="ppid">ppid {node.row.ppid}</span>
    <span class="sep">·</span>
    <span class="name" title={node.row.name}><bdi>{node.row.name}</bdi></span>
    <span class="sep">·</span>
    <span class="env" title={t("processMetrics.namespace")}><bdi>{node.row.envLabel}</bdi></span>
    <span class="sep">·</span>
    <span class="cpu">{t("processMetrics.cpu")}: {metricLabel(displayCpuMetric(node.row.cpu))}</span>
    <span class="sep">·</span>
    <span class="rss">{t("processMetrics.rss")}: {metricLabel(displayRssMetric(node.row.rss))}</span>
    {#if node.row.truncated}
      <span class="sep">·</span>
      <span class="flag">{t("processMetrics.truncated")}</span>
    {/if}
  </li>
  {#if node.children.length > 0}
    <ul class="tree-children">
      {#each node.children as child (child.row.pid)}
        {@render treeNode(child, depth + 1)}
      {/each}
    </ul>
  {/if}
{/snippet}

{#if tree.length > 0}
  <ul class="process-tree" data-testid="agent-process-tree">
    {#each tree as root (root.row.pid)}
      {@render treeNode(root, 0)}
    {/each}
  </ul>
{/if}

<style>
  .process-tree,
  .tree-children {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .tree-children {
    padding-inline-start: calc(0.75rem + var(--depth, 0) * 0.5rem);
    border-inline-start: 1px solid var(--border-str);
    margin-inline-start: 0.35rem;
  }

  .tree-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    align-items: baseline;
    font-size: 0.68rem;
    color: var(--fg-dim);
    padding: 0.15rem 0;
    direction: ltr;
  }

  .pid,
  .ppid {
    font-family: monospace;
  }

  .name {
    max-width: 12rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .env {
    font-style: italic;
    max-width: 8rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .flag {
    color: var(--accent);
  }

  .sep {
    opacity: 0.45;
  }
</style>
<script lang="ts">
import type { ProcessRow } from "@drive-coding/core"
import { getI18n } from "$lib/context"
import {
  buildProcessTree,
  displayCpuMetric,
  displayRssMetric,
  type ProcessTreeNode,
} from "$lib/util/process-diag-display"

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
  <li
    class="tree-row"
    style:--depth={depth}
    data-testid="process-tree-node"
    title={`ppid ${node.row.ppid} · ${t("processMetrics.namespace")}: ${node.row.envLabel}`}
  >
    <span class="name"><bdi>{node.row.name}</bdi></span>
    <span class="pid">{node.row.pid}</span>
    <span class="sep">·</span>
    <span class="metric">{t("processMetrics.cpu")} {metricLabel(displayCpuMetric(node.row.cpu))}</span>
    <span class="sep">·</span>
    <span class="metric">{t("processMetrics.rss")} {metricLabel(displayRssMetric(node.row.rss))}</span>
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
    padding-inline-start: 0.6rem;
    border-inline-start: 1px solid var(--border-str);
    margin-inline-start: 0.3rem;
  }

  .tree-row {
    display: flex;
    align-items: baseline;
    gap: 0.3rem;
    min-width: 0;
    padding: 0.1rem 0;
    font-size: 0.68rem;
    color: var(--fg-dim);
    direction: ltr;
    white-space: nowrap;
  }

  .name {
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    flex: 0 1 auto;
  }

  .pid {
    font-family: monospace;
    opacity: 0.7;
    flex-shrink: 0;
  }

  .metric {
    flex-shrink: 0;
  }

  .flag {
    color: var(--accent);
  }

  .sep {
    opacity: 0.45;
  }
</style>

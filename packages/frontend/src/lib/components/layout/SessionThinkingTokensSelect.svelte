<script lang="ts">
/**
 * SessionThinkingTokensSelect — thinking-tokens control extracted from SessionOptionsPanel.
 */
import Select, { type SelectOption } from "$lib/components/ui/Select.svelte"
import { getI18n, getSession } from "$lib/context"

const t = getI18n().t
const session = getSession()

const THINKING_VALUES: Record<string, number | null> = {
  off: null,
  low: 4000,
  medium: 8000,
  high: 16000,
}

let thinkingLevel = $state<string>("off")

async function onThinkingChange(v: string) {
  thinkingLevel = v
  const n = THINKING_VALUES[v] ?? null
  await session.setThinkingTokens(n)
}

const thinkingOptions = $derived<SelectOption[]>([
  { value: "off", label: t("agentOptions.thinking.off") },
  { value: "low", label: t("agentOptions.thinking.low") },
  { value: "medium", label: t("agentOptions.thinking.medium") },
  { value: "high", label: t("agentOptions.thinking.high") },
])
</script>

{#if session.supports.thinkingTokens}
  <label class="flex flex-col gap-1">
    <span class="text-[11px] px-1" style="color:var(--fg-dim)">{t("agentOptions.thinking.label")}</span>
    <Select
      value={thinkingLevel}
      options={thinkingOptions}
      title={t("agentOptions.thinking.label")}
      ariaLabel={t("agentOptions.thinking.label")}
      onchange={onThinkingChange}
    />
  </label>
{/if}
<script lang="ts">
import { env } from "$env/dynamic/public"
import Select, { type SelectOption } from "$lib/components/ui/Select.svelte"
import { getI18n, getSettings } from "$lib/context"
import { resolveSessionTransport, type SessionTransport } from "$lib/session/session-transport"
import SettingsCard from "./SettingsCard.svelte"

const settings = getSettings()
const t = getI18n().t

// ─── session transport ─── (slice transport-polish C4)
// העדפה קבועה (localStorage). null = לא נבחרה → env נבחר. בחירה ידנית גוברת על env.
// ה-Select מציג את האפקטיבי לסשן הבי (resolveSessionTransport({ stored: null, env }))
// כשההעדפה null — לא את העקיפה (sessionStorage), שגוברת רק בטאב הזה.
const sessionTransportOptions = $derived<SelectOption[]>([
  { value: "ws", label: t("settings.sessionTransport.ws") },
  { value: "http", label: t("settings.sessionTransport.http") },
])

const sessionTransportDisplay = $derived(
  settings.sessionTransport ??
    resolveSessionTransport({ stored: null, env: env.PUBLIC_SESSION_TRANSPORT }),
)
</script>

<SettingsCard title={t("settings.sessionTransport.label")}>
  <label class="flex flex-col gap-1.5">
    <span class="text-[13px]" style="color:var(--fg-dim)">{t("settings.sessionTransport.label")}</span>
    <Select
      options={sessionTransportOptions}
      value={sessionTransportDisplay}
      title={t("settings.sessionTransport.label")}
      onchange={(v) => settings.setSessionTransport(v as SessionTransport)}
    />
  </label>
</SettingsCard>

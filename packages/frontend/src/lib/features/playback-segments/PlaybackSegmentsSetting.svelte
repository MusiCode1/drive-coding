<script lang="ts">
import SettingToggle from "$lib/components/settings/SettingToggle.svelte"
import { getI18n, getSettings } from "$lib/context"

const t = getI18n().t
const settings = getSettings()
</script>

<SettingToggle
  label={t("settings.toggle.showPlaybackSegments")}
  checked={settings.showPlaybackSegments}
  onCheckedChange={settings.setShowPlaybackSegments}
/>

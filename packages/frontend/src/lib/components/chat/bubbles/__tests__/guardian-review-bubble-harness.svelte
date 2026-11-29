<script lang="ts">
import { setI18n, setSettings } from "$lib/context"
import type { ToolBubble as ToolBubbleType } from "$lib/types/bubble"
import type { I18nVM } from "$lib/view-models/i18n.svelte"
import type { Settings } from "$lib/view-models/settings.svelte"
import GuardianReviewBubble from "../GuardianReviewBubble.svelte"

let { bubble, showTools = true }: { bubble: ToolBubbleType; showTools?: boolean } = $props()

const fakeI18n = { t: (key: string) => key } as unknown as I18nVM
const fakeSettings = {
  get showTools() {
    return showTools
  },
} as unknown as Settings

setI18n(fakeI18n)
setSettings(fakeSettings)
</script>

<GuardianReviewBubble {bubble} />

<script lang="ts">
import { getSettings } from "$lib/context"
import PlaybackSegmentsPanel from "./PlaybackSegmentsPanel.svelte"

const settings = getSettings()
</script>

{#if settings.showPlaybackSegments}
  <div class="bounds">
    <PlaybackSegmentsPanel />
  </div>
{/if}

<style>
  /* The chat shell already follows the keyboard height via --kb. */
  .bounds {
    position: absolute;
    inset: max(8px, var(--safe-t)) max(8px, var(--safe-r))
      max(8px, var(--safe-b)) max(8px, var(--safe-l));
    top: min(25%, calc(3.75rem + var(--safe-t)));
    pointer-events: none;
    z-index: 24;
  }
</style>

<script lang="ts">
import SessionMemoPad from "$lib/components/session/SessionMemoPad.svelte"
import PlaybackSegmentsOverlay from "$lib/features/playback-segments/PlaybackSegmentsOverlay.svelte"
</script>

<SessionMemoPad />
{#if __FE_PLAYBACK_SEGMENTS__}
  <PlaybackSegmentsOverlay />
{/if}

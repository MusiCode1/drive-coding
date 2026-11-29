<script lang="ts">
import { page } from "$app/state"
import FileContentViewer from "$lib/components/modals/FileContentViewer.svelte"
import { getI18n } from "$lib/context"
import { viewedFileName } from "$lib/util/file-view-content"
import { readFileViewUri } from "$lib/util/file-view-url"

const t = getI18n().t
const uri = $derived(readFileViewUri(page.url.search))
const title = $derived((uri === null ? undefined : viewedFileName(uri)) ?? t("contentViewer.title"))
</script>

<svelte:head>
  <title>{title}</title>
</svelte:head>

<main class="mx-auto w-full max-w-5xl p-4 sm:p-8">
  <h1 class="mb-4 break-words text-xl font-semibold" dir="auto">{title}</h1>
  {#if uri === null}
    <p role="alert">{t("fileView.invalid")}</p>
  {:else}
    {#key uri}
      <FileContentViewer {uri} {title} />
    {/key}
  {/if}
</main>

<script lang="ts">
import MarkdownContent from "$lib/components/chat/bubbles/MarkdownContent.svelte"
import { getI18n } from "$lib/context"
import { viewedFileDirectory, viewedFileName } from "$lib/util/file-view-content"
import { buildFileProxyUrl, localFileUri } from "$lib/util/file-view-url"
import { type ViewedFile, watchFileView } from "$lib/util/load-file-view"

let { uri, title }: { uri: string; title?: string } = $props()
const t = getI18n().t
const localUri = $derived(localFileUri(uri))
const source = $derived(localUri === null ? null : buildFileProxyUrl(localUri))
const name = $derived(title ?? (localUri === null ? undefined : viewedFileName(localUri)))
let file = $state<ViewedFile>()
let blobUrl = $state("")
let audioError = $state(false)

$effect(() => {
  file = undefined
  blobUrl = ""
  audioError = false
  if (localUri === null || source === null) return

  return watchFileView(localUri, source, (result, objectUrl) => {
    file = result
    blobUrl = objectUrl
  })
})
</script>

{#if localUri === null || source === null}
  <p role="alert">{t("fileView.invalid")}</p>
{:else if !file}
  <p role="status">{t("fileView.loading")}</p>
{:else if file.kind === "error"}
  <p role="alert">{t(file.message)}</p>
{:else}
  {#if file.kind === "empty"}
    <p role="status">{t("fileView.empty")}</p>
  {:else if file.kind === "audio"}
    <audio controls preload="metadata" src={source} class="viewer-audio" onerror={() => { audioError = true }}></audio>
    {#if audioError}<p role="alert">{t("fileView.failed")}</p>{/if}
  {:else if file.kind === "image"}
    <img src={blobUrl} class="viewer-image" alt={name ?? t("contentViewer.title")} />
  {:else if file.kind === "pdf"}
    <iframe src={blobUrl} class="pdf-frame" title={name ?? t("contentViewer.title")}></iframe>
  {:else if file.kind === "markdown"}
    <MarkdownContent text={file.text} variant="viewer" imageCwd={viewedFileDirectory(localUri)} />
  {:else if file.kind === "text"}
    <pre class="plain-text" dir="auto">{file.text}</pre>
  {/if}

  <div class="file-actions">
    {#if file.kind === "audio" || file.kind === "pdf" || file.kind === "pdf-link"}
      <a href={source} target="_blank" rel="noopener noreferrer" class="text-link">{t("fileView.open")}</a>
    {/if}
    {#if blobUrl}
      <a href={blobUrl} download={name ?? ""} class="text-link">{t("fileView.download")}</a>
    {/if}
  </div>
{/if}

<style>
  .viewer-image {
    max-width: 100%;
    height: auto;
    object-fit: contain;
    display: block;
    margin: 0 auto;
    border-radius: 6px;
  }

  .pdf-frame {
    width: 100%;
    height: 70dvh;
    border: none;
    border-radius: 6px;
  }

  .text-link {
    color: var(--accent, #4f8cff);
    text-decoration: underline;
  }

  .file-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    margin-block: 1rem;
  }

  .plain-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .viewer-audio {
    width: 100%;
  }
</style>

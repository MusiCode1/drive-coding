<script lang="ts">
import MarkdownContent from "$lib/components/chat/bubbles/MarkdownContent.svelte"
import { getI18n } from "$lib/context"
import { fetchFileForViewer } from "$lib/engines/file-viewer-load"
import { isAudioFileUri } from "$lib/util/audio-file-uri"
import { baseContentType, isRenderableText } from "$lib/util/content-type"
import { fsFileProxyUrl, imageCwdFromFileUri } from "$lib/util/file-uri-codec"
import { canRenderPdfInline } from "$lib/util/pdf-render-support"

const t = getI18n().t

let { uri, title }: { uri: string; title?: string } = $props()

let contentType = $state("")
let blobUrl = $state("")
let markdownText = $state("")
let error = $state("")

$effect(() => {
  contentType = ""
  blobUrl = ""
  markdownText = ""
  error = ""
  if (isAudioFileUri(uri)) return () => {}

  let cancelled = false
  let localBlobUrl = ""
  fetchFileForViewer(uri)
    .then((result) => {
      if (cancelled) return
      contentType = result.contentType
      if (result.kind === "text") markdownText = result.text
      else {
        localBlobUrl = URL.createObjectURL(result.blob)
        blobUrl = localBlobUrl
      }
    })
    .catch((e) => {
      if (!cancelled) error = String(e)
    })
  return () => {
    cancelled = true
    if (localBlobUrl) URL.revokeObjectURL(localBlobUrl)
  }
})

const baseType = $derived(baseContentType(contentType))
</script>

{#if error}
  <a href={uri} target="_blank" rel="noreferrer" class="text-link">{t("contentViewer.download")} — {error}</a>
{:else if isAudioFileUri(uri)}
  <audio controls preload="metadata" src={fsFileProxyUrl(uri)} class="viewer-audio"></audio>
{:else if baseType.startsWith("image/")}
  <img src={blobUrl} class="viewer-image" alt={title ?? t("contentViewer.title")} />
{:else if baseType === "application/pdf" && canRenderPdfInline()}
  <iframe src={blobUrl} class="pdf-frame" title={title ?? t("contentViewer.title")}></iframe>
{:else if baseType === "application/pdf"}
  <a href={blobUrl} target="_blank" rel="noreferrer" class="text-link">{t("contentViewer.download")}</a>
{:else if isRenderableText(contentType)}
  <MarkdownContent text={markdownText} variant="viewer" imageCwd={imageCwdFromFileUri(uri)} />
{:else if blobUrl}
  <a href={blobUrl} download class="text-link">{t("contentViewer.download")}</a>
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
  .viewer-audio {
    width: 100%;
  }
</style>
import { isAudioFileUri } from "./audio-file-uri"
import { fileViewError, fileViewKind } from "./file-view-content"
import { readLocalFilePath } from "./file-view-url"
import { canRenderPdfInline } from "./pdf-render-support"

type TextFile = { kind: "markdown" | "text"; text: string; blob: Blob }
type BinaryFile = { kind: "image" | "pdf" | "pdf-link" | "download"; blob: Blob }

export type ViewedFile =
  | TextFile
  | BinaryFile
  | { kind: "audio" }
  | { kind: "empty"; blob?: Blob }
  | { kind: "error"; message: ReturnType<typeof fileViewError> }

export async function loadFileView(
  uri: string,
  source: string,
  signal: AbortSignal,
): Promise<ViewedFile> {
  const audio = isAudioFileUri(readLocalFilePath(uri) ?? uri)
  const response = await fetch(source, {
    signal,
    ...(audio ? { headers: { Range: "bytes=0-0" } } : {}),
  })

  if (audio && response.status === 416) return { kind: "empty" }
  if (!response.ok) return { kind: "error", message: fileViewError(response.status) }
  if (audio) {
    await response.body?.cancel()
    return { kind: "audio" }
  }

  const kind = fileViewKind(response.headers.get("content-type") ?? "", canRenderPdfInline())
  const blob = await response.blob()
  if (blob.size === 0) return { kind: "empty", blob }
  if (kind === "markdown" || kind === "text") return { kind, text: await blob.text(), blob }
  return { kind, blob }
}

/** Own the pending read and any blob URL for one mounted file. */
export function watchFileView(
  uri: string,
  source: string,
  publish: (file: ViewedFile, objectUrl: string) => void,
): () => void {
  const controller = new AbortController()
  let objectUrl = ""
  loadFileView(uri, source, controller.signal)
    .then((file) => {
      if (controller.signal.aborted) return
      if ("blob" in file && file.blob) objectUrl = URL.createObjectURL(file.blob)
      publish(file, objectUrl)
    })
    .catch(() => {
      if (!controller.signal.aborted) publish({ kind: "error", message: "fileView.failed" }, "")
    })

  return () => {
    controller.abort()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}

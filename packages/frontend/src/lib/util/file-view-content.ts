import { baseContentType, isRenderableText } from "./content-type"
import { localFileUri, readLocalFilePath } from "./file-view-url"

export function viewedFileName(uri: string): string | undefined {
  return readLocalFilePath(uri)?.split(/[\\/]/).at(-1) || undefined
}

export function viewedFileDirectory(uri: string): string {
  const path = readLocalFilePath(uri) ?? ""
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  if (separator <= 0) return "/"
  const directory = path.slice(0, separator)
  const absoluteDirectory = /^[a-z]:$/i.test(directory) ? `${directory}/` : directory
  return localFileUri(absoluteDirectory)?.slice("file://".length) ?? "/"
}

export function fileViewKind(contentType: string, pdfInline: boolean) {
  const type = baseContentType(contentType)
  if (isRenderableText(type)) return "markdown"
  if (type === "text/plain") return "text"
  if (type.startsWith("image/")) return "image"
  if (type === "application/pdf") return pdfInline ? "pdf" : "pdf-link"
  return "download"
}

export function fileViewError(status: number) {
  switch (status) {
    case 400:
      return "fileView.invalid"
    case 403:
      return "fileView.forbidden"
    case 404:
      return "fileView.missing"
    case 413:
      return "fileView.tooLarge"
    case 415:
      return "fileView.unsupported"
    default:
      return "fileView.failed"
  }
}

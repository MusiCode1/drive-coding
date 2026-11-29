import { describe, expect, it, vi } from "vitest"
import { fileViewKind, viewedFileDirectory, viewedFileName } from "./file-view-content"
import { loadFileView } from "./load-file-view"

describe("file rendering", () => {
  it.each([
    ["text/markdown; charset=utf-8", true, "markdown"],
    ["text/plain; charset=utf-8", true, "text"],
    ["image/svg+xml", true, "image"],
    ["application/pdf", true, "pdf"],
    ["application/pdf", false, "pdf-link"],
    ["text/html", true, "download"],
    ["application/octet-stream", true, "download"],
  ] as const)("classifies %s with PDF inline=%s", (type, inline, expected) => {
    expect(fileViewKind(type, inline)).toBe(expected)
  })

  it("resolves the filename and relative image directory", () => {
    expect(viewedFileName("file:///tmp/מסמך%20עבודה.md")).toBe("מסמך עבודה.md")
    expect(viewedFileDirectory("file:///tmp/a%25b/readme.md")).toBe("/tmp/a%25b")
    expect(viewedFileDirectory("file:///README.md")).toBe("/")
    expect(viewedFileDirectory("file://C:%5Cwork%5CREADME.md")).toBe("C:%5Cwork")
  })
})

describe("loading from the file proxy", () => {
  const signal = new AbortController().signal
  const source = "https://backend.example/api/fs/file"

  it.each([
    [403, "fileView.forbidden"],
    [404, "fileView.missing"],
    [413, "fileView.tooLarge"],
    [415, "fileView.unsupported"],
  ] as const)("maps HTTP %s to a local error", async (status, message) => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status }))
    try {
      await expect(loadFileView("file:///tmp/a.md", source, signal)).resolves.toEqual({
        kind: "error",
        message,
      })
    } finally {
      fetchMock.mockRestore()
    }
  })

  it("treats a zero-byte document as empty", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { headers: { "content-type": "text/markdown" } }))
    try {
      await expect(loadFileView("file:///tmp/empty.md", source, signal)).resolves.toMatchObject({
        kind: "empty",
      })
    } finally {
      fetchMock.mockRestore()
    }
  })

  it("checks audio with a one-byte range before native playback", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("x", { status: 206 }))
    try {
      await expect(loadFileView("file:///tmp/a.mp3", source, signal)).resolves.toEqual({
        kind: "audio",
      })
      expect(fetchMock).toHaveBeenCalledWith(source, { signal, headers: { Range: "bytes=0-0" } })
    } finally {
      fetchMock.mockRestore()
    }
  })
})

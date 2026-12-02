// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { absolutePathToFileUri, fileUriToAbsolutePath } from "./file-uri-codec"
import { renderMarkdown } from "./markdown"
import { decideImageSrc } from "./markdown-image-src"

it("keeps labeled local file links within the proxy after sanitizing", () => {
  const uri = absolutePathToFileUri("/projects/% #/100%.md")
  const container = document.createElement("div")
  container.innerHTML = renderMarkdown(`[Open project text](${uri})`)
  const anchor = container.querySelector("a")
  expect(anchor?.textContent).toBe("Open project text")
  expect(new URL(anchor?.href ?? "").searchParams.get("uri")).toBe(uri)
  expect(new URL(anchor?.href ?? "").pathname).toBe("/api/fs/file")
})

it("keeps a malformed file URI as text", () => {
  const container = document.createElement("div")
  container.innerHTML = renderMarkdown("[Open project text](file:///projects/%zz.md)")
  expect(container.querySelector("a")).toBeNull()
  expect(container.textContent?.trim()).toBe("Open project text")
})

describe("markdown relative images with encoded cwd", () => {
  it("resolves relative image under folder with spaces", () => {
    const cwd = "/srv/dc-projects/p1/a b"
    const d = decideImageSrc("pic.png", cwd)
    expect(d.kind).toBe("proxy")
    if (d.kind !== "proxy") return
    const uri = absolutePathToFileUri("/srv/dc-projects/p1/a b/pic.png")
    expect(d.src).toContain(encodeURIComponent(uri))
  })

  it("resolves Hebrew segment in path", () => {
    const cwd = "/srv/dc-projects/p1/עברית"
    const d = decideImageSrc("./chart.png", cwd)
    expect(d.kind).toBe("proxy")
    if (d.kind !== "proxy") return
    const param = d.src.split("uri=")[1] ?? ""
    const fileUri = decodeURIComponent(param)
    expect(fileUriToAbsolutePath(fileUri)).toBe(`${cwd}/chart.png`)
  })
})

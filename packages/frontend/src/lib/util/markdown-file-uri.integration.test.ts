import { describe, expect, it } from "vitest"
import { decideImageSrc } from "./markdown-image-src"
import { absolutePathToFileUri, fileUriToAbsolutePath } from "./file-uri-codec"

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
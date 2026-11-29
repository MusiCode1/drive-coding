import { describe, expect, it } from "vitest"
import {
  absolutePathToFileUri,
  fileNameFromFileUri,
  fileUriToAbsolutePath,
  fsFileProxyUrl,
  imageCwdFromFileUri,
} from "./file-uri-codec"

describe("file-uri-codec round-trip", () => {
  const cases = [
    "/tmp/hebrew-עברית.md",
    "/tmp/a b.md",
    "/tmp/100%.md",
    "/tmp/a#hash.md",
    "/tmp/q?mark.md",
    "/tmp/pic with spaces.png",
    "/tmp/double%2520encoded.md",
  ]

  it.each(cases)("path → uri → path: %s", (abs) => {
    const uri = absolutePathToFileUri(abs)
    expect(fileUriToAbsolutePath(uri)).toBe(abs)
  })

  it("100%.md vs a b.md — URIs differ", () => {
    const pct = absolutePathToFileUri("/proj/100%.md")
    const space = absolutePathToFileUri("/proj/a b.md")
    expect(pct).not.toBe(space)
    expect(pct).toContain("100%25")
    expect(space).toContain("a%20b")
  })

  it("file:// passthrough round-trip preserves meaning", () => {
    const uri = absolutePathToFileUri("/tmp/a b.md")
    expect(fileUriToAbsolutePath(uri)).toBe("/tmp/a b.md")
    expect(fileUriToAbsolutePath(uri)).toBe(fileUriToAbsolutePath(uri))
  })

  it("malformed percent in uri → null path", () => {
    expect(fileUriToAbsolutePath("file:///tmp/%ZZ/bad.md")).toBeNull()
  })

  it("proxy query encodes canonical uri once", () => {
    const uri = absolutePathToFileUri("/tmp/a b.md")
    const url = fsFileProxyUrl(uri)
    const param = url.split("uri=")[1] ?? ""
    expect(param).toBe(encodeURIComponent(uri))
    expect(decodeURIComponent(param)).toBe(uri)
  })

  it("fileNameFromFileUri decodes segments", () => {
    const uri = absolutePathToFileUri("/tmp/a b.md")
    expect(fileNameFromFileUri(uri)).toBe("a b.md")
  })

  it("imageCwdFromFileUri for markdown relative images", () => {
    const uri = absolutePathToFileUri("/srv/dc-projects/p1/notes/readme.md")
    expect(imageCwdFromFileUri(uri)).toBe("/srv/dc-projects/p1/notes")
  })
})
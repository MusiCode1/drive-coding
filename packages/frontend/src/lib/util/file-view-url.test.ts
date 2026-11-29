import { describe, expect, it } from "vitest"
import { buildFileViewHref, readFileViewUri, readLocalFileFromProxyHref } from "./file-view-url"

const app = "https://chat.example"
const backend = "https://backend.example"
const uri = "file:///tmp/מסמך%20עבודה.md"

describe("file viewer URLs", () => {
  it("round trips the full URI through one query encoding", () => {
    const link = new URL(buildFileViewHref(uri), app)
    expect(link.pathname).toBe("/view/file")
    expect(readFileViewUri(link.search)).toBe(uri)
  })

  it.each([
    "?uri=file:///tmp/%ff.md",
    "?uri=file:///tmp/a.md&uri=file:///tmp/b.md",
    "?uri=https://foreign.example/a.md",
  ])("rejects invalid viewer queries %s", (search) => {
    expect(readFileViewUri(search)).toBeNull()
  })

  it.each([app, backend, ""])("recognizes the exact proxy on %s", (origin) => {
    const query = new URLSearchParams({ uri })
    expect(readLocalFileFromProxyHref(`${origin}/api/fs/file?${query}`, [app, backend])).toBe(uri)
  })

  it.each(["/tmp/a b.md", "C:\\work\\a.md", "file:///C:/work/a.md"])(
    "retains supported absolute paths %s",
    (value) => {
      const href = `/api/fs/file?${new URLSearchParams({ uri: value })}`
      expect(readLocalFileFromProxyHref(href, [app])).toMatch(/^file:\/\//)
    },
  )

  it.each([
    "https://foreign.example/api/fs/file?uri=file:///tmp/a.md",
    "/other/api/fs/file?uri=file:///tmp/a.md",
    "/api/fs/file?uri=https://foreign.example/a.md",
    "/api/fs/file?uri=file://foreign.example/a.md",
    "/api/fs/file?uri=file:///tmp/a.md&uri=file:///tmp/b.md",
    "/api/fs/file?uri=file%253A%252F%252F%252Ftmp%252Fa.md",
    "/api/fs/file?uri=file:///tmp/%25zz.md",
  ])("leaves %s alone", (href) => {
    expect(readLocalFileFromProxyHref(href, [app])).toBeNull()
  })
})

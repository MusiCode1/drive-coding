import { describe, expect, it } from "vitest"
import {
  folderPickerStartPath,
  isAtPickerNavigationRoot,
  isPathUnderProjectRoot,
  pickDefaultCwd,
  pickerNavigationRoot,
} from "./project-root-cwd"

const optsSplit = {
  homeDir: "/home/agent",
  projectRoots: ["/srv/dc-projects/p1", "/srv/dc-projects/p2"],
}

const optsNormal = { homeDir: "/home/agent" }

describe("pickDefaultCwd", () => {
  it("normal mode: lastCwd then homeDir", () => {
    expect(pickDefaultCwd(optsNormal, "/custom").cwd).toBe("/custom")
    expect(pickDefaultCwd(optsNormal, "").cwd).toBe("/home/agent")
  })

  it("split: allowed lastCwd kept", () => {
    expect(pickDefaultCwd(optsSplit, "/srv/dc-projects/p1/app").cwd).toBe("/srv/dc-projects/p1/app")
  })

  it("split: disallowed lastCwd → first root + flag", () => {
    const r = pickDefaultCwd(optsSplit, "/tmp/outside")
    expect(r.cwd).toBe("/srv/dc-projects/p1")
    expect(r.rejectedLastCwd).toBe(true)
  })

  it("split: empty lastCwd → first root", () => {
    expect(pickDefaultCwd(optsSplit, "").cwd).toBe("/srv/dc-projects/p1")
  })
})

describe("folder picker bounds", () => {
  it("isPathUnderProjectRoot", () => {
    expect(isPathUnderProjectRoot("/srv/dc-projects/p1/a", "/srv/dc-projects/p1")).toBe(true)
    expect(isPathUnderProjectRoot("/srv/dc-projects/p1", "/srv/dc-projects/p1")).toBe(true)
    expect(isPathUnderProjectRoot("/srv/other", "/srv/dc-projects/p1")).toBe(false)
  })

  it("pickerNavigationRoot picks containing root", () => {
    expect(pickerNavigationRoot("/srv/dc-projects/p2/deep", optsSplit.projectRoots!)).toBe(
      "/srv/dc-projects/p2",
    )
  })

  it("isAtPickerNavigationRoot", () => {
    expect(isAtPickerNavigationRoot("/srv/dc-projects/p1", "/srv/dc-projects/p1")).toBe(true)
    expect(isAtPickerNavigationRoot("/srv/dc-projects/p1/sub", "/srv/dc-projects/p1")).toBe(
      false,
    )
  })

  it("folderPickerStartPath rejects outside startPath", () => {
    expect(
      folderPickerStartPath(optsSplit, "", "/etc/passwd"),
    ).toBe("/srv/dc-projects/p1")
  })
})
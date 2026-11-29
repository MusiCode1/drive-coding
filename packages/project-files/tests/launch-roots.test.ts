import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { launchRootsFromEnv, validateSplitProjectRoots } from "../src/launch-roots.js"

describe("launchRootsFromEnv", () => {
  it("parses colon-separated roots", () => {
    const roots = launchRootsFromEnv({ DC_LAUNCHER_CWD_ROOTS: "/srv/a:/srv/b" })
    expect(roots).toEqual([resolve("/srv/a"), resolve("/srv/b")])
  })

  it("returns empty when unset", () => {
    expect(launchRootsFromEnv({})).toEqual([])
  })
})

describe("validateSplitProjectRoots", () => {
  const temps: string[] = []
  afterEach(() => {
    for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true })
  })

  it("requires roots when launcher socket is set", () => {
    expect(validateSplitProjectRoots({ AGENT_LAUNCHER_SOCKET: "/run/x.sock" }, undefined)).toBe(
      "split deployment requires DC_LAUNCHER_CWD_ROOTS",
    )
  })

  it("rejects overlap with backend state", () => {
    const state = mkdtempSync(join(tmpdir(), "dc-state-"))
    temps.push(state)
    const err = validateSplitProjectRoots(
      {
        AGENT_LAUNCHER_SOCKET: "/run/x.sock",
        DC_LAUNCHER_CWD_ROOTS: state,
      },
      state,
    )
    expect(err).toBe("project root overlaps backend state directory")
  })

  it("rejects a project root that contains backend state", () => {
    const env = { AGENT_LAUNCHER_SOCKET: "/run/x.sock", DC_LAUNCHER_CWD_ROOTS: "/workspace" }
    expect(validateSplitProjectRoots(env, "/workspace/state")).toBe(
      "project root overlaps backend state directory",
    )
    expect(validateSplitProjectRoots(env, "/workspace-state")).toBeUndefined()
  })

  it("rejects nested roots regardless of order", () => {
    const env = { AGENT_LAUNCHER_SOCKET: "/run/x.sock" }
    expect(validateSplitProjectRoots({ ...env, DC_LAUNCHER_CWD_ROOTS: "/a:/a/b" }, undefined)).toBe(
      "project roots overlap",
    )
    expect(validateSplitProjectRoots({ ...env, DC_LAUNCHER_CWD_ROOTS: "/a/b:/a" }, undefined)).toBe(
      "project roots overlap",
    )
  })
})

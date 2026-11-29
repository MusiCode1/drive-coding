import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { resolveSplitFileContext } from "../src/project-files/split-context.js"

const temps: string[] = []

afterEach(async () => {
  for (const t of temps.splice(0)) {
    await rm(t, { recursive: true, force: true })
  }
})

describe("resolveSplitFileContext", () => {
  it("throws when launcher is set without project roots", () => {
    expect(() =>
      resolveSplitFileContext(
        { AGENT_LAUNCHER_SOCKET: "/x", DC_FILES_SOCKET: "/f" } as NodeJS.ProcessEnv,
        "/tmp/state",
      ),
    ).toThrow(/DC_LAUNCHER_CWD_ROOTS/)
  })

  it("returns context with be serve dirs", async () => {
    const state = await mkdtemp(join(tmpdir(), "pf-split-ctx-"))
    temps.push(state)
    const ctx = resolveSplitFileContext(
      {
        AGENT_LAUNCHER_SOCKET: "/x",
        DC_LAUNCHER_CWD_ROOTS: "/srv/p",
        DC_FILES_SOCKET: "/shared/files.sock",
      } as NodeJS.ProcessEnv,
      state,
    )
    expect(ctx?.filesSocket).toBe("/shared/files.sock")
    expect(ctx?.beServeRoots[0]).toBe(join(state, "recordings"))
  })
})
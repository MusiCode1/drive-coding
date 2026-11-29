import { describe, expect, it } from "vitest"
import { buildMinimalShellEnv, shellEnvLeaksSecrets } from "./minimal-env.js"

describe("minimal shell env", () => {
  it("drops DC_MASTER_KEY and other secrets", () => {
    const env = buildMinimalShellEnv({ DC_MASTER_KEY: "leak", PATH: "/bin", HOME: "/h" }, "/proj")
    expect(env.DC_MASTER_KEY).toBeUndefined()
    expect(shellEnvLeaksSecrets(env)).toBeUndefined()
  })

  it("negative control: full process env must turn red", () => {
    const bad = { PATH: "/bin", DC_MASTER_KEY: "x" }
    expect(shellEnvLeaksSecrets(bad)).toBe("DC_MASTER_KEY")
  })
})

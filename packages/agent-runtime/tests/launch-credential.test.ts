import { describe, expect, it } from "vitest"
import {
  LaunchCredentialSchema,
  scrubCredentialForwardedEnv,
  TEMPLATE_PROTECTED_ENV_KEYS,
} from "../src/client/launch-credential.js"

describe("launch credential", () => {
  it("rejects credential that overrides template HOME", () => {
    expect(() =>
      scrubCredentialForwardedEnv({
        HOME: "/tmp/evil",
        CLI_SPECS_JSON: "{}",
      }),
    ).toThrow(/HOME/)
  })

  it("accepts only allowed forwarded keys", () => {
    const out = scrubCredentialForwardedEnv({
      CLI_SPECS_JSON: "{}",
      OPENCODE_BIN: "/usr/bin/opencode",
    })
    expect(out).toEqual({
      CLI_SPECS_JSON: "{}",
      OPENCODE_BIN: "/usr/bin/opencode",
    })
    expect(TEMPLATE_PROTECTED_ENV_KEYS.has("PATH")).toBe(true)
  })

  it("validates launch shape with arktype", () => {
    const payload = LaunchCredentialSchema({
      agentId: "00000000-0000-4000-8000-000000000001",
      cliKind: "cursor",
      cwd: "/tmp",
    })
    expect(payload instanceof Error).toBe(false)
  })
})
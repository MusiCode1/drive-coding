import { describe, expect, it } from "vitest"
import {
  encodeControlRequest,
  parseControlResponse,
} from "../src/client/control-protocol.js"

describe("launcher control protocol", () => {
  it("round-trips success response", () => {
    const raw = parseControlResponse('{"ok":true,"invocationId":"abc","unit":"dc-agent@id"}')
    expect(raw).toEqual({ ok: true, invocationId: "abc", unit: "dc-agent@id" })
  })

  it("encodes launch request with newline", () => {
    const line = encodeControlRequest({
      op: "launch",
      agentId: "00000000-0000-4000-8000-000000000001",
      cliKind: "cursor",
      cwd: "/tmp",
    })
    expect(line.endsWith("\n")).toBe(true)
    expect(JSON.parse(line)).toMatchObject({ op: "launch", cliKind: "cursor" })
  })
})
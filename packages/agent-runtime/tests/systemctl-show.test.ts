import { describe, expect, it } from "vitest"
import { parseSystemctlShow } from "../src/host/systemctl-show.js"

describe("parseSystemctlShow", () => {
  it("does not associate units by position without Id lines", () => {
    const stdout = `MainPID=1
ActiveState=active
InvocationID=a
ControlGroup=/cg/a

MainPID=2
ActiveState=active
InvocationID=b
ControlGroup=/cg/b
`
    expect(parseSystemctlShow(stdout).size).toBe(0)
  })

  it("parses by Id regardless of property order", () => {
    const stdout = `MainPID=42
ControlGroup=/user.slice/dc.slice/dc-agent-a.service
Id=dc-agent-a.service
ActiveState=active
InvocationID=abc

Id=dc-agent-b.service
ActiveState=inactive
MainPID=0
InvocationID=def
ControlGroup=/user.slice/dc.slice/dc-agent-b.service
`
    const map = parseSystemctlShow(stdout)
    const a = map.get("dc-agent-a.service")
    expect(a?.mainPid).toBe(42)
    expect(a?.active).toBe(true)
    expect(a?.invocationId).toBe("abc")
    const b = map.get("dc-agent-b.service")
    expect(b?.active).toBe(false)
    expect(b?.mainPid).toBe(null)
  })
})

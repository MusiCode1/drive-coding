import assert from "node:assert/strict"
import { formatContextLostNotice } from "@drive-coding/core/voice/live-connection-prompt"
import { describe, expect, it, vi } from "vitest"
import { wireConnectionEvents } from "./live-connection-events"

function setup(withCues = true) {
  const play = vi.fn()
  const deps = {
    injectSeed: vi.fn(),
    sendContext: vi.fn(),
    setPaused: vi.fn(),
    setError: vi.fn(),
    cues: withCues ? { play } : undefined,
  }
  const on = vi.fn<(event: string, handler: (...args: never[]) => void) => () => void>(
    () => () => {},
  )
  wireConnectionEvents({ on }, deps)

  function emit(event: "reconnected" | "connection_lost", payload: unknown) {
    const handler = on.mock.calls.find(([name]) => name === event)?.[1]
    assert(handler)
    const dispatch = handler as (payload: unknown) => void
    dispatch(payload)
  }

  return { deps, emit, play }
}

describe("wireConnectionEvents", () => {
  it("preserves a resumed session without injecting anything", () => {
    const { deps, emit, play } = setup()
    emit("reconnected", { resumed: true })
    expect(deps.injectSeed).not.toHaveBeenCalled()
    expect(deps.sendContext).not.toHaveBeenCalled()
    expect(deps.setError).not.toHaveBeenCalled()
    expect(deps.setPaused).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()
  })

  it("restores seed before sending one spoken notice after a fresh connection", () => {
    const { deps, emit } = setup()
    emit("reconnected", { resumed: false })
    expect(deps.injectSeed).toHaveBeenCalledExactlyOnceWith()
    expect(deps.sendContext).toHaveBeenCalledExactlyOnceWith(formatContextLostNotice(), "speakable")
    expect(deps.injectSeed).toHaveBeenCalledBefore(deps.sendContext)
  })

  it.each([true, false])("reports loss even when cues available=%s", (withCues) => {
    const { deps, emit, play } = setup(withCues)
    emit("connection_lost", undefined)
    expect(deps.setPaused).toHaveBeenCalledExactlyOnceWith(false)
    expect(deps.setError).toHaveBeenCalledExactlyOnceWith("live.error.dropped")
    expect(deps.setPaused).toHaveBeenCalledBefore(deps.setError)
    expect(play.mock.calls).toEqual(withCues ? [["error"]] : [])
    expect(deps.injectSeed).not.toHaveBeenCalled()
    expect(deps.sendContext).not.toHaveBeenCalled()
  })
})

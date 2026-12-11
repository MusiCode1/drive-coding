import { expect, test, vi } from "vitest"
import { waitForPlaylistItem } from "../../src/audio-playlist-admission"

test("playlist wait releases its resolver and its optional timer together", async () => {
  const resolvers = new Map<string, () => void>()
  const cancel = vi.fn()
  let expire: (() => void) | undefined
  const schedule = vi.fn((callback: () => void) => {
    expire = callback
    return cancel
  })

  const ready = waitForPlaylistItem(resolvers, "ready", schedule, 6_000)
  expect(schedule).toHaveBeenCalledWith(expect.any(Function), 6_000)
  resolvers.get("ready")?.()
  await expect(ready).resolves.toBe(true)
  expect(resolvers.has("ready")).toBe(false)
  expect(cancel).toHaveBeenCalledTimes(1)

  const timedOut = waitForPlaylistItem(resolvers, "timed-out", schedule, 6_000)
  expire?.()
  await expect(timedOut).resolves.toBe(false)
  expect(resolvers.has("timed-out")).toBe(false)
  expect(cancel).toHaveBeenCalledTimes(2)

  const scheduledByOwner = waitForPlaylistItem(resolvers, "owner", schedule)
  resolvers.get("owner")?.()
  await expect(scheduledByOwner).resolves.toBe(true)
  expect(resolvers.has("owner")).toBe(false)
  expect(schedule).toHaveBeenCalledTimes(2)
  expect(cancel).toHaveBeenCalledTimes(2)
})

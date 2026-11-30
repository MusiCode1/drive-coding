import { compareOrderKey } from "@drive-coding/core/voice/tts-queue"
import type { PlaylistItem } from "./audio-playlist.svelte"

export function insertPlaylistItem(
  items: PlaylistItem[],
  item: PlaylistItem,
  cursor: number,
): boolean {
  const pointedAtItem = cursor < items.length
  let index = items.length
  while (index > 0) {
    const previous = items[index - 1]
    if (!previous || compareOrderKey(item.orderKey, previous.orderKey) >= 0) break
    index--
  }
  items.splice(index, 0, item)
  // At idle-park, an insertion at the cursor is the next new item.
  return index < cursor || (index === cursor && pointedAtItem)
}

export function waitForPlaylistItem(
  resolvers: Map<string, () => void>,
  segmentId: string,
  timeoutMs?: number,
): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const finish = (ready: boolean) => {
    resolvers.delete(segmentId)
    clearTimeout(timer)
    resolve(ready)
  }
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(false), timeoutMs)
  resolvers.set(segmentId, () => finish(true))
  return promise
}

export function invalidateIncompleteItem(
  item: PlaylistItem,
  cancel: (segmentId: string) => void,
  invalidate: (item: PlaylistItem) => void,
  cancelUnprepared: boolean,
): void {
  const prepared = item.state === "ready" || item.state === "playing"
  if (cancelUnprepared || prepared) {
    try {
      cancel(item.segmentId)
    } catch {
      // The audio sink may have already cancelled the segment.
    }
  }
  if (prepared || item.state === "reserved" || item.state === "loading") {
    item.state = "reserved"
    item.needsRefetch = true
    invalidate(item)
  }
}

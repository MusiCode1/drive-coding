import { compareOrderKey, type OrderKey } from "@drive-coding/core/voice/tts-queue"
import type { AudioPlaylistTransport, PlaylistItem } from "./audio-playlist.svelte"
import { observePlaybackRequest } from "./playback-request-observation"
import type { PlaybackRequestWindow, TtsRequestQueue } from "./tts-request-queue"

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

export function playlistRequestWindow(
  items: readonly PlaylistItem[],
  cursor: number,
  transport: AudioPlaylistTransport,
  isComplete: (segmentId: string) => boolean,
): PlaybackRequestWindow | undefined {
  const head = items[cursor]
  if (transport !== "playing" || !head) return undefined
  const next = items[cursor + 1]
  return {
    current: head.segmentId,
    next: next?.segmentId,
    currentReady: isComplete(head.segmentId),
    admit(id) {
      const item = id === head.segmentId ? head : next
      item?.owner?.preparePending?.(id)
    },
  }
}

export function announcePlaylistReservation(
  queue: TtsRequestQueue,
  items: readonly PlaylistItem[],
  cursor: number,
  segmentId: string,
  text?: string,
): void {
  // Publish only after insertion so observers can match the live playlist entry.
  observePlaybackRequest(queue, segmentId, text)?.("queued")
  queue.retainActive(items[cursor]?.segmentId, items[cursor + 1]?.segmentId)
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

/** Explicit navigation can replay its target and, when rewinding, already played audio through its origin. */
export class PlaylistReplay {
  revision = 0
  #target?: string
  #through?: OrderKey

  navigate(target: string | undefined, rewindFrom: OrderKey | undefined): void {
    this.revision++
    this.#target = target
    if (rewindFrom && (!this.#through || compareOrderKey(rewindFrom, this.#through) > 0)) {
      this.#through = rewindFrom
    }
  }

  shouldReplay(item: PlaylistItem): boolean {
    if (this.#through && compareOrderKey(item.orderKey, this.#through) > 0)
      this.#through = undefined
    const targeted = item.segmentId === this.#target
    this.#target = undefined
    return (
      (item.state === "done" && (targeted || this.#through !== undefined)) ||
      (item.state === "skipped" && targeted)
    )
  }

  clear(): void {
    this.#target = undefined
    this.#through = undefined
  }
}

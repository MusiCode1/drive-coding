import { clampToBox, createPadDrag, type Pos, reclampElement } from "$lib/util/pad-drag"

const storageKey = "drive-coding.playback-segments.position"

export const corners = ["top-left", "top-right", "bottom-left", "bottom-right"] as const
type Corner = (typeof corners)[number]
type Placement = Pos | Corner

function readPlacement(): Placement {
  try {
    const saved = window.localStorage.getItem(storageKey)
    if (corners.some((corner) => corner === saved)) return saved as Corner
    const pos: unknown = JSON.parse(saved ?? "null")
    if (
      pos &&
      typeof pos === "object" &&
      "left" in pos &&
      typeof pos.left === "number" &&
      Number.isFinite(pos.left) &&
      "top" in pos &&
      typeof pos.top === "number" &&
      Number.isFinite(pos.top)
    ) {
      return { left: pos.left, top: pos.top }
    }
  } catch {
    // Storage can be unavailable or the saved position malformed.
  }
  return "top-right"
}

export class PlaybackPanelPlacement {
  element = $state<HTMLElement | null>(null)
  position = $state<Pos | null>(null)
  #placement: Placement = readPlacement()
  #pointerId?: number

  readonly drag = createPadDrag({
    getEl: () => this.element,
    onPos: (pos) => (this.position = pos),
  })

  #remember(placement: Placement): void {
    this.#placement = placement
    try {
      window.localStorage.setItem(
        storageKey,
        typeof placement === "string" ? placement : JSON.stringify(placement),
      )
    } catch {
      // Dragging still works for the current page.
    }
  }

  startDrag(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0 || !this.element?.offsetParent) return
    this.#pointerId = event.pointerId
    this.drag.onpointerdown(event)
  }

  finishDrag(event: PointerEvent): void {
    if (event.pointerId !== this.#pointerId) return
    this.#pointerId = undefined
    this.drag.onpointerup(event)
    if (this.drag.consumeDrag() && this.position) this.#remember(this.position)
    this.reclamp()
  }

  chooseCorner(event: Event & { currentTarget: HTMLSelectElement }): void {
    const value = event.currentTarget.value
    const corner = corners.find((item) => item === value)
    if (!corner) return
    this.#remember(corner)
    this.reclamp()
    event.currentTarget.value = ""
  }

  reclamp(): void {
    if (this.#pointerId !== undefined) return
    const element = this.element
    const box = element?.offsetParent?.getBoundingClientRect()
    if (!element || !box) return
    if (typeof this.#placement === "string") {
      const size = { width: element.offsetWidth, height: element.offsetHeight }
      this.position = clampToBox(
        {
          left: this.#placement.endsWith("left") ? 0 : box.width,
          top: this.#placement.startsWith("top") ? 0 : box.height,
        },
        size,
        box,
      )
    } else {
      this.position = reclampElement(element, this.#placement) ?? this.#placement
    }
  }
}

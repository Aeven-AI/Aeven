/**
 * Rearranging the pill strip by dragging. A mouse or pen lifts a pill once it
 * has travelled past a few pixels; a finger lifts one by holding it, so a swipe
 * still scrolls the strip.
 *
 * During a drag the pills move by inline transforms alone, and the new order is
 * reported once, on drop: no pane renders at pointer cadence.
 */
import { useEffect, useRef } from 'react'

/** Pointer travel, in pixels, that lifts a pill under a mouse and abandons a finger's hold. */
const TRAVEL = 6

/** How long a finger rests on a pill before it lifts; shorter than the platforms' own long press. */
const HOLD_MS = 280

/** Distance from either end of the strip within which a lifted pill scrolls it. */
const EDGE = 32

/** Pixels the strip scrolls per frame while a pill is held at its end. */
const EDGE_STEP = 8

/** Duration of the neighbours' shift and of the dropped pill's settle. */
const SETTLE_MS = 150

/** One pill as laid out at the start of the drag; its position ignores any transform in play. */
interface PillBox {
  readonly element: HTMLElement
  readonly left: number
  readonly width: number
}

/** A pointer held on a pill; `boxes` is empty until the pill lifts. */
interface Press {
  readonly pointerId: number
  readonly pill: HTMLElement
  readonly startX: number
  readonly startY: number
  readonly startScroll: number
  x: number
  boxes: readonly PillBox[]
  from: number
  to: number
  offset: number
  moved: boolean
  /** A long press asked for the pill's menu while the pill was held. */
  menu: boolean
  hold: number | undefined
  frame: number | undefined
}

/** What the strip does with a finished gesture. */
export interface PillDragHandlers {
  /**
   * Place a pill at a position among the open pills.
   * @param id - the dragged surface.
   * @param index - its position once moved.
   */
  readonly move: (id: string, index: number) => void
  /**
   * Open a pill's menu, for a touch long press released without dragging.
   * @param id - the held surface.
   * @param x - pointer x, in viewport pixels.
   * @param y - pointer y, in viewport pixels.
   */
  readonly menu: (id: string, x: number, y: number) => void
}

/**
 * Let the pills of a strip be dragged into a new order.
 * @param strip - the strip element, or null while it is not mounted.
 * @param order - key of the current pill order; a change abandons a drag in progress.
 * @param handlers - what a finished gesture does.
 */
export function usePillDrag(strip: HTMLElement | null, order: string, handlers: PillDragHandlers): void {
  const latest = useRef(handlers)
  useEffect(() => { latest.current = handlers })
  // The click that follows a drag's release belongs to the drag, not to the
  // button under it. Held across effects: the drop itself changes `order`.
  const swallowClick = useRef(false)

  useEffect(() => {
    if (strip === null) return undefined
    let press: Press | undefined

    const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

    /** Pick the held pill up; a strip with nothing to rearrange ends the gesture instead. */
    const lift = (current: Press): boolean => {
      const boxes = [...strip.querySelectorAll<HTMLElement>('[data-sidebar-right-surface]')]
        .map(element => ({ element, left: element.offsetLeft, width: element.offsetWidth }))
      const from = boxes.findIndex(box => box.element === current.pill)
      if (from === -1 || boxes.length < 2) {
        release()
        return false
      }
      current.boxes = boxes
      current.from = from
      current.to = from
      current.pill.setPointerCapture(current.pointerId)
      current.pill.dataset.lifted = ''
      if (!still()) {
        for (const box of boxes) {
          if (box.element !== current.pill) box.element.style.transition = `transform ${String(SETTLE_MS)}ms ease`
        }
      }
      return true
    }

    const layout = (current: Press) => {
      const { boxes, from } = current
      const held = boxes[from]
      const first = boxes[0]
      const last = boxes.at(-1)
      const second = boxes[1]
      if (held === undefined || first === undefined || last === undefined || second === undefined) return
      const travel = current.x - current.startX + strip.scrollLeft - current.startScroll
      const left = Math.min(Math.max(held.left + travel, first.left), last.left + last.width - held.width)
      const right = left + held.width
      current.offset = left - held.left
      held.element.style.transform = `translateX(${String(current.offset)}px)`
      // A neighbour gives way once the held pill's leading edge passes its middle.
      const shift = held.width + second.left - first.left - first.width
      let to = from
      boxes.forEach((box, index) => {
        if (index === from) return
        const middle = box.left + box.width / 2
        let by = 0
        if (index > from && right > middle) {
          by = -shift
          to = Math.max(to, index)
        } else if (index < from && left < middle) {
          by = shift
          to = Math.min(to, index)
        }
        box.element.style.transform = by === 0 ? '' : `translateX(${String(by)}px)`
      })
      current.to = to
    }

    const scrollAtEdge = () => {
      const current = press
      if (current === undefined) return
      current.frame = undefined
      const rect = strip.getBoundingClientRect()
      const step = current.x < rect.left + EDGE ? -EDGE_STEP : current.x > rect.right - EDGE ? EDGE_STEP : 0
      if (step === 0) return
      const before = strip.scrollLeft
      strip.scrollLeft += step
      if (strip.scrollLeft === before) return
      layout(current)
      current.frame = requestAnimationFrame(scrollAtEdge)
    }

    /** End the gesture, returning every pill to its laid-out place. */
    const release = (): Press | undefined => {
      const ended = press
      if (ended === undefined) return undefined
      press = undefined
      window.clearTimeout(ended.hold)
      if (ended.frame !== undefined) cancelAnimationFrame(ended.frame)
      for (const { element } of ended.boxes) {
        element.style.transform = ''
        element.style.transition = ''
      }
      delete ended.pill.dataset.lifted
      if (ended.pill.hasPointerCapture(ended.pointerId)) ended.pill.releasePointerCapture(ended.pointerId)
      return ended
    }

    /** Ease a released pill from where the pointer left it into its place. */
    const settle = (pill: HTMLElement, distance: number) => {
      if (distance === 0 || still()) return
      pill.animate(
        [{ transform: `translateX(${String(distance)}px)` }, { transform: 'translateX(0)' }],
        { duration: SETTLE_MS, easing: 'ease' },
      )
    }

    const cancel = () => {
      const ended = release()
      if (ended !== undefined) settle(ended.pill, ended.offset)
    }

    const onDown = (event: PointerEvent) => {
      swallowClick.current = false
      if (press !== undefined || !event.isPrimary || event.button !== 0) return
      const pill = (event.target as Element).closest<HTMLElement>('[data-sidebar-right-surface]')
      if (pill === null) return
      const current: Press = {
        pointerId: event.pointerId, pill, startX: event.clientX, startY: event.clientY, startScroll: strip.scrollLeft,
        x: event.clientX, boxes: [], from: 0, to: 0, offset: 0, moved: false, menu: false, hold: undefined, frame: undefined,
      }
      press = current
      if (event.pointerType === 'touch') current.hold = window.setTimeout(() => { lift(current) }, HOLD_MS)
    }

    const onMove = (event: PointerEvent) => {
      const current = press
      if (current === undefined || event.pointerId !== current.pointerId) return
      // The button came up where this window could not see it.
      if (event.buttons === 0) {
        cancel()
        return
      }
      current.x = event.clientX
      if (!current.moved) {
        if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < TRAVEL) return
        if (current.boxes.length === 0) {
          // A finger that travels before its hold completes is scrolling.
          if (event.pointerType === 'touch') {
            release()
            return
          }
          if (!lift(current)) return
        }
        current.moved = true
      }
      layout(current)
      current.frame ??= requestAnimationFrame(scrollAtEdge)
    }

    const onUp = (event: PointerEvent) => {
      if (press === undefined || event.pointerId !== press.pointerId) return
      const ended = release()
      if (ended === undefined) return
      const id = ended.pill.dataset.sidebarRightSurface ?? ''
      if (!ended.moved) {
        if (!ended.menu) return
        swallowClick.current = true
        latest.current.menu(id, event.clientX, event.clientY)
        return
      }
      swallowClick.current = true
      const held = ended.boxes[ended.from]
      const target = ended.boxes[ended.to]
      if (held === undefined || target === undefined) return
      // Moving right, the pill ends where its target's right edge was.
      const place = ended.to > ended.from ? target.left + target.width - held.width : target.left
      settle(ended.pill, held.left + ended.offset - place)
      if (ended.to !== ended.from) latest.current.move(id, ended.to)
    }

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === press?.pointerId) cancel()
    }

    const onClick = (event: MouseEvent) => {
      // A keyboard press on a button reports no click count and is never a release.
      if (!swallowClick.current || event.detail === 0) return
      swallowClick.current = false
      event.preventDefault()
      event.stopPropagation()
    }

    // Android asks for the menu partway through a touch hold, which would take
    // the pill from under the finger; it opens on release instead, if nothing moved.
    const onContextMenu = (event: MouseEvent) => {
      if (press === undefined || press.boxes.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      press.menu = true
    }

    // Only a non-passive listener can keep a lifted pill's finger from
    // scrolling the strip, and the browser then sends no pointercancel.
    const onTouchMove = (event: TouchEvent) => {
      if (press !== undefined && press.boxes.length > 0 && event.cancelable) event.preventDefault()
    }

    // Ahead of the column's own Escape, which leaves full screen.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || press === undefined || press.boxes.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      swallowClick.current = true
      cancel()
    }

    strip.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    strip.addEventListener('click', onClick, true)
    strip.addEventListener('contextmenu', onContextMenu, true)
    strip.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('keydown', onKey, true)
    return () => {
      release()
      strip.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      strip.removeEventListener('click', onClick, true)
      strip.removeEventListener('contextmenu', onContextMenu, true)
      strip.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [strip, order])
}

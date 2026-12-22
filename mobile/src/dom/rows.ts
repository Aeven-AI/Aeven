/**
 * `content-visibility: auto`: a long list mounts only the rows near the reader.
 *
 * A row keeps its own box always, so positions, anchors and the scrollable range stay what they are. Its content is
 * dropped while it is far away, and the box holds the height the content last had.
 */

import { startTransition, useLayoutEffect, useRef, useState } from 'react'
import { reportLayout, type DomElement } from './document'
import { getEnv } from './env'

/** Distances from the scrollport, in scrollport heights, at which a row's content mounts and is dropped. */
const MOUNT_WITHIN = 1.5
const DROP_BEYOND = 4
/** Height assumed for a row that never rendered. */
const UNKNOWN = 140

interface Row { readonly element: DomElement; shown: boolean; height: number | undefined; kept: boolean; show(next: boolean): void }

/** The windowed rows of one scroller. */
class Rows {
  private readonly rows = new Map<DomElement, Row>()
  private queued = false
  private opened = false
  constructor(private readonly scroller: DomElement) {
    scroller.addEventListener('scroll', this.queue)
    scroller.contentListeners.add(this.queue)
  }

  add(row: Row): () => void {
    this.rows.set(row.element, row)
    this.queue()
    return () => { this.rows.delete(row.element) }
  }
  private readonly queue = (): void => {
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => { this.queued = false; this.update() })
  }
  /** Mount the end of the list before its first paint: a conversation opens at its newest message. */
  open(list: DomElement): void {
    if (this.opened) return
    this.opened = true
    let filled = 0
    const children = list.children
    for (let at = children.length - 1; at >= 0 && filled < getEnv().height * 1.2; at--) {
      const row = this.rows.get(children[at] as DomElement)
      if (row === undefined) continue
      this.show(row, true)
      filled += row.height ?? UNKNOWN
    }
  }
  private settling = false
  /** Rows changed height: whoever holds the reader's place hears of it before the new layout is drawn. */
  settle(list: DomElement): void {
    if (this.settling) return
    this.settling = true
    queueMicrotask(() => { this.settling = false; reportLayout(list) })
  }
  private show(row: Row, shown: boolean): void { if (row.shown !== shown) { row.shown = shown; row.show(shown) } }

  private update(): void {
    const frame = this.scroller.getBoundingClientRect()
    const screen = Math.max(frame.height, 1)
    if (frame.height === 0) return
    const near: Row[] = []
    const far: Row[] = []
    for (const list of new Set([...this.rows.values()].map(row => row.element.parentElement))) {
      if (list === null) continue
      const rows = list.children.map(child => this.rows.get(child)).filter(row => row !== undefined)
      // Rows are in flow order, so the first one in reach is found by halving and the rest follow it.
      const box = (at: number): { top: number; bottom: number } => (rows[at] as Row).element.getBoundingClientRect()
      const first = (limit: number): number => {
        let low = 0
        let high = rows.length
        while (low < high) { const middle = (low + high) >>> 1; if (box(middle).bottom < limit) low = middle + 1; else high = middle }
        return low
      }
      const from = first(frame.top - screen * MOUNT_WITHIN)
      const to = first(frame.bottom + screen * MOUNT_WITHIN)
      for (let at = from; at <= Math.min(to, rows.length - 1); at++) near.push(rows[at] as Row)
      const keepFrom = first(frame.top - screen * DROP_BEYOND)
      const keepTo = first(frame.bottom + screen * DROP_BEYOND)
      rows.forEach((row, at) => { if ((at < keepFrom || at > keepTo) && row.shown && !row.kept && row.height !== undefined) far.push(row) })
    }
    const missing = near.filter(row => !row.shown)
    if (missing.length === 0 && far.length === 0) return
    const visible = missing.filter((row) => { const { top, bottom } = row.element.getBoundingClientRect(); return bottom > frame.top && top < frame.bottom })
    for (const row of visible) this.show(row, true)
    startTransition(() => {
      for (const row of missing) this.show(row, true)
      for (const row of far) this.show(row, false)
    })
  }
}

const scrollers = new WeakMap<DomElement, Rows>()
function rowsOf(element: DomElement): Rows | undefined {
  let scroller = element.parentElement
  while (scroller !== null && scroller.scrollPart === undefined) scroller = scroller.parentElement
  if (scroller === null) return undefined
  let rows = scrollers.get(scroller)
  if (rows === undefined) scrollers.set(scroller, rows = new Rows(scroller))
  return rows
}

/**
 * Follow whether a row's content is mounted.
 * @param element - the row.
 * @param enabled - whether its style asks for `content-visibility: auto`.
 * @returns the height to hold while the content is dropped, or undefined while it is mounted.
 */
export function useRow(element: DomElement, enabled: boolean): number | undefined {
  const [row] = useState<Row>(() => ({ element, shown: !enabled, height: undefined, kept: false, show: () => {} }))
  const [shown, setShown] = useState(!enabled)
  row.show = setShown
  useLayoutEffect(() => {
    if (!enabled) return
    const rows = rowsOf(element)
    if (rows === undefined) { setShown(true); return }
    const remove = rows.add(row)
    const measure = (_width: number, height: number): void => { if (row.shown && height > 0) row.height = height }
    // A row the reader touched holds state of its own, such as an opened tool call: it stays.
    const keep = (): void => { row.kept = true }
    element.layoutListeners.add(measure)
    element.addEventListener('pointerdown', keep)
    const list = element.parentElement
    // Runs once the whole list is in: a microtask still precedes the paint.
    if (list !== null) queueMicrotask(() => { rows.open(list) })
    return () => { remove(); element.layoutListeners.delete(measure); element.removeEventListener('pointerdown', keep) }
  }, [element, enabled, row])
  const counted = useRef(shown)
  useLayoutEffect(() => {
    if (counted.current === shown) return
    counted.current = shown
    if (element.parentElement !== null) rowsOf(element)?.settle(element.parentElement)
  }, [element, shown])
  element.skipped = enabled && !shown
  return enabled && !shown ? row.height ?? UNKNOWN : undefined
}

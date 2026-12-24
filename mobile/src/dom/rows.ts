/**
 * `content-visibility: auto`: a long list mounts only the rows near the reader.
 *
 * A row's content is dropped while it is far away, and its box holds the height the content last had. A row that never
 * rendered has no known height, and many render nothing at all: it takes no room until it is mounted, from the reader
 * outward, so nothing in the list ever has a height that turns out to be another. The same holds for a row that is
 * hidden, as the steps of a folded turn are: it mounts nothing until it shows. A row whose style states its height is known
 * from the start, and only the first ones, as many as fill a screen, mount with the list.
 */

import { startTransition, useLayoutEffect, useRef, useState } from 'react'
import { reportLayout, window, type DomElement } from './document'
import { getEnv } from './env'
import { beforePaint } from './priority'

/** Distances from the scrollport, in scrollport heights, at which a row's content mounts and is dropped. */
const MOUNT_WITHIN = 1.5
const DROP_BEYOND = 12
/** The same for rows of a stated height: single lines, which mount again at little cost. */
const DROP_LINE_BEYOND = 4
/** How far ahead of a scroll rows mount, in milliseconds of its speed, and the most that adds in scrollport heights. */
const AHEAD_MS = 500
const AHEAD_MOST = 5
/** Rows mounted at a time around the reader, nearest first: the ones after them follow with the commit that shows these. */
const NEAREST = 8
/** Screens around the reader within which rows are measured in idle time. Those further away wait until the reader comes
 * closer: measuring one costs as much as showing it. */
const MEASURE_WITHIN = 3
/** When rows of unknown height mount: before the reader runs out of content, or in idle time. */
type Pace = 'now' | 'idle'
/** Rows measured at a time: as many as the reader may need soon, or few enough that a touch does not wait for them. */
const BATCH = { now: 8, idle: 2 }
/** How many points of a first screen one more row is counted for, to mount about a screen before the first paint. */
const LIKELY = 140
/** The same for the rows of an opened fold, which are mostly single lines. */
const LIKELY_LINE = 40
/** Rows of each list that mounted in its render under way, which may take several turns; its commit ends the count. */
const unfolding = new WeakMap<DomElement, number>()
/** @returns whether a row that begins to show mounts at once: the first ones of a list do, as many as fill a screen. */
function unfolds(list: DomElement): boolean {
  const count = unfolding.get(list) ?? 0
  if (count >= getEnv().height / LIKELY_LINE) return false
  unfolding.set(list, count + 1)
  return true
}
/** What {@link useRow} returns for a row whose height nobody knows yet. */
export const UNMEASURED = -1

interface Row { readonly element: DomElement; shown: boolean; height: number | undefined; kept: boolean; readonly drop: number; show(next: boolean): void }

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
  /** Mount the end of the list before it is painted: a conversation opens at its newest message, and grows there. */
  open(list: DomElement): void {
    let filled = this.opened ? Infinity : 0
    this.opened = true
    const children = list.children
    for (let at = children.length - 1; at >= 0; at--) {
      const row = this.rows.get(children[at] as DomElement)
      if (row === undefined) continue
      if (row.shown || row.height !== undefined) { if (filled === Infinity) return; continue }
      if (filled !== Infinity && filled >= getEnv().height * 1.2) return
      this.show(row, true)
      filled += LIKELY
    }
  }
  private settling = false
  /** Rows changed height: whoever holds the reader's place hears of it before the new layout is drawn. */
  settle(list: DomElement): void {
    this.queue()
    if (this.settling) return
    this.settling = true
    queueMicrotask(() => { this.settling = false; reportLayout(list) })
  }
  private show(row: Row, shown: boolean): void { if (row.shown !== shown) { row.shown = shown; row.show(shown) } }

  private idle = 0
  /** Mount rows of unknown height; the commit that shows them asks for the next ones. */
  private measure(rows: readonly Row[], pace: Pace): void {
    (window.cancelIdleCallback as (id: number) => void)(this.idle)
    if (pace === 'now') { for (const row of rows) this.show(row, true); return }
    this.idle = (window.requestIdleCallback as (run: () => void) => number)(() => { startTransition(() => { for (const row of rows) this.show(row, true) }) })
  }

  /** What the rows nobody has measured may take, for whoever asks how much content there is. */
  waiting(): number {
    let count = 0
    for (const row of this.rows.values()) if (!row.shown && row.height === undefined) count++
    return count * LIKELY
  }

  private seen = { top: 0, at: 0 }
  /** How many points further the scroll gets at its present speed; negative on the way up. */
  private lead(): number {
    const { top, at } = this.seen
    this.seen = { top: this.scroller.scrollTop, at: performance.now() }
    const passed = this.seen.at - at
    return passed > 200 || passed <= 0 ? 0 : (this.seen.top - top) / passed * AHEAD_MS
  }

  private update(): void {
    const frame = this.scroller.getBoundingClientRect()
    const screen = Math.max(frame.height, 1)
    if (frame.height === 0) return
    const lead = Math.max(-AHEAD_MOST * screen, Math.min(AHEAD_MOST * screen, this.lead()))
    const near: Row[] = []
    const far: Row[] = []
    const next: Row[] = []
    let pace: Pace = 'idle'
    for (const list of new Set([...this.rows.values()].map(row => row.element.parentElement))) {
      if (list === null) continue
      const all = list.children.map(child => this.rows.get(child)).filter(row => row !== undefined)
      const rows = all.filter(row => row.shown || row.height !== undefined)
      // Rows are in flow order, so the first one in reach is found by halving and the rest follow it.
      const box = (at: number): { top: number; bottom: number } => (rows[at] as Row).element.getBoundingClientRect()
      const first = (limit: number): number => {
        let low = 0
        let high = rows.length
        while (low < high) { const middle = (low + high) >>> 1; if (box(middle).bottom < limit) low = middle + 1; else high = middle }
        return low
      }
      const from = first(frame.top - screen * MOUNT_WITHIN + Math.min(0, lead))
      const to = first(frame.bottom + screen * MOUNT_WITHIN + Math.max(0, lead))
      for (let at = from; at <= Math.min(to, rows.length - 1); at++) near.push(rows[at] as Row)
      const drop = all[0]?.drop ?? DROP_BEYOND
      const keepFrom = first(frame.top - screen * drop)
      const keepTo = first(frame.bottom + screen * drop)
      if (rows.length < all.length) {
        const reader = rows.length === 0 ? all.length : all.indexOf(rows[Math.min(first(frame.top), rows.length - 1)] as Row)
        // Without enough measured rows around it the screen would run out of content.
        const above = rows.length === 0 ? 0 : (frame.top - box(0).top) / screen
        const below = rows.length === 0 ? 0 : (box(rows.length - 1).bottom - frame.bottom) / screen
        const waiting = all.map((row, at) => ({ row, at })).filter(({ row, at }) => !row.shown && row.height === undefined && (at < reader ? above : below) < MEASURE_WITHIN)
        if (waiting.some(({ at }) => (at < reader ? above : below) < MOUNT_WITHIN)) pace = 'now'
        next.push(...waiting.sort((a, b) => Math.abs(a.at - reader) - Math.abs(b.at - reader)).slice(0, BATCH.now).map(({ row }) => row))
      }
      rows.forEach((row, at) => { if ((at < keepFrom || at > keepTo) && row.shown && !row.kept && row.height !== undefined) far.push(row) })
    }
    if (next.length > 0) this.measure(next.slice(0, BATCH[pace]), pace)
    const missing = near.filter(row => !row.shown)
    if (missing.length === 0 && far.length === 0) return
    const away = missing.map((row) => { const { top, bottom } = row.element.getBoundingClientRect(); return { row, away: Math.max(frame.top - bottom, top - frame.bottom, 0) } }).sort((a, b) => a.away - b.away)
    away.forEach(({ row, away: distance }, at) => { if (distance === 0 || at < NEAREST) this.show(row, true) })
    if (far.length > 0) startTransition(() => { for (const row of far) this.show(row, false) })
  }
}

const scrollers = new WeakMap<DomElement, Rows>()
/**
 * What the rows of a scroller that nobody has measured yet may take: they have no height until then.
 * @param scroller - the scroller.
 * @returns their likely height in points.
 */
export function unmeasuredHeight(scroller: DomElement): number { return scrollers.get(scroller)?.waiting() ?? 0 }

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
 * @param around - the element that holds it.
 * @param enabled - whether its style asks for `content-visibility: auto`.
 * @param hidden - whether the row is not displayed.
 * @param stated - the height its style states, if it does.
 * @returns the height to hold while the content is dropped, {@link UNMEASURED} before it is known, or undefined while
 *   the content is mounted.
 */
export function useRow(element: DomElement, around: DomElement, enabled: boolean, hidden: boolean, stated?: number): number | undefined {
  const [row] = useState<Row>(() => ({ element, shown: !enabled || (stated !== undefined && !hidden && unfolds(around)), height: stated, kept: false, drop: stated === undefined ? DROP_BEYOND : DROP_LINE_BEYOND, show: () => {} }))
  const [shown, setShown] = useState(row.shown)
  row.show = setShown
  const [folded, setFolded] = useState(hidden)
  if (folded !== hidden) {
    setFolded(hidden)
    if (enabled && !hidden && !shown && unfolds(around)) { row.shown = true; setShown(true) }
  }
  useLayoutEffect(() => {
    if (!enabled || hidden) return
    // Rows of a stated height that come in later mount by their place: one screenful at once is all such a list needs.
    if (stated === undefined) unfolding.delete(around)
    const rows = rowsOf(element)
    if (rows === undefined) { setShown(true); return }
    const remove = rows.add(row)
    const measure = (_width: number, height: number): void => { if (row.shown) row.height = height }
    // A row the reader touched holds state of its own, such as an opened tool call: it stays.
    const keep = (): void => { row.kept = true }
    element.layoutListeners.add(measure)
    element.addEventListener('pointerdown', keep)
    const list = element.parentElement
    // Runs once the whole list is in: a microtask still precedes the paint.
    if (list !== null) queueMicrotask(() => { beforePaint(() => { rows.open(list) }) })
    return () => { remove(); element.layoutListeners.delete(measure); element.removeEventListener('pointerdown', keep) }
  }, [element, around, enabled, hidden, stated, row])
  const counted = useRef(shown)
  useLayoutEffect(() => {
    if (counted.current === shown) return
    counted.current = shown
    if (element.parentElement !== null) rowsOf(element)?.settle(element.parentElement)
  }, [element, shown])
  element.skipped = enabled && !shown
  return enabled && !shown ? row.height ?? UNMEASURED : undefined
}

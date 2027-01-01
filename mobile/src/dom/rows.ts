/**
 * `content-visibility: auto`: a long list mounts only the rows near the reader.
 *
 * A row's content is dropped while it is far away, and its box holds the height the content last had. A row that never
 * rendered holds the height its style expects (`contain-intrinsic-block-size`), or the middle one of the measured rows of
 * its kind, so the list has its whole length from the
 * start and the reader scrolls through all of it at once; the content mounts as the row comes near, and the scroller
 * holds the reader's place when a row above turns out to have another height. While the scroll is at rest the rows
 * further out mount too, a few with each frame, so a scroll that starts finds its rows there and mounts nothing on its
 * way. A row that is hidden, as the steps of a
 * folded turn are, mounts nothing until it shows. A row whose style states its height is known from the start, and only
 * the first ones, as many as fill a screen, mount with the list.
 */

import { startTransition, useLayoutEffect, useRef, useState } from 'react'
import { restViews } from '../../modules/motion'
import { reportLayout, window, type DomElement } from './document'
import { getEnv } from './env'
import { beforePaint } from './priority'

/** Distances from the scrollport, in scrollport heights, at which a row's content mounts and is dropped. */
const MOUNT_WITHIN = 1.5
const DROP_BEYOND = 12
/**
 * How far below the reader a conversation's rows mount while the scroll is at rest, and stay, in scrollport heights: a
 * travel to the end has them as its lead over the rows that mount on its way. Each screen of them takes two to three
 * megabytes. A reader at the end has none there.
 */
const BELOW_WITHIN = 24
/** The same for rows of a stated height. */
const DROP_LINE_BEYOND = 12
/** How far out rows mount while the scroll is at rest, in scrollport heights, and how long after its last move that is. */
const REST_WITHIN = 8
const REST_MS = 120
/**
 * How far out a row's pictures hold their bitmaps, in scrollport heights. A row stays mounted much further out than
 * that, and a conversation with many pictures would hold more decoded pictures than a phone's graphics memory takes:
 * past its limit the phone uploads every picture again with each frame.
 */
const PICTURES_WITHIN = 3
/** How long a jump waits at most for the rows it lands on. */
const BRING_MS = 400
/** How much of the end of a travel mounts at once, in scrollport heights. */
const LANDING = 2.5
/** How far ahead of a scroll rows mount, in milliseconds of its speed, and the most that adds in scrollport heights. */
const AHEAD_MS = 500
const AHEAD_MOST = 5
/**
 * Rows mounted at a time ahead of the reader, nearest first, as a transition: React renders them in slices between
 * frames, so a tall answer holds no frame up. The next ones follow once these are in. A row in sight mounts at once.
 */
const NEAREST = 3
/** The same on the way of a travel, which the native side moves: a larger share holds no frame up and has fewer commits. */
const ON_THE_WAY = 24
/** How many milliseconds longer a travel takes for each screen of its way that has to mount first. */
const LONGER_MS = 30
/** Of how many updates one looks for rows to drop. */
const SWEEP_EVERY = 8
/** The height a row is expected to have when its style does not say. */
export const LIKELY = 140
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
/**
 * What the rows that were measured came to, by the height their style expects: rows of one kind share it, in whichever
 * list they stand. A row nobody has measured takes the middle one of its kind, as the lists of native feeds do: the
 * average would follow a single row far from the rest, as the last row of a conversation is, which fills the screen.
 */
interface Kind { readonly heights: number[]; readonly ratios: number[]; height: number | undefined; ratio: number | undefined }
const measured = new Map<number, Kind>()
/** The most rows of a kind that are kept: the latest ones. */
const SAMPLE = 63
/** Points a character of text adds to a row before any row that states its text was measured: about 70 to a line. */
const PER_CHARACTER = 0.4
function middle(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[(sorted.length - 1) >>> 1] as number
}
/**
 * @param guess - the height the row's style expects, which names its kind.
 * @param chars - how much text the row says it holds, if it says.
 * @returns the height to expect of a row nobody has measured.
 */
function expected(guess: number, chars: number | undefined): number {
  const kind = measured.get(guess)
  if (chars !== undefined && chars > 0) return Math.max(guess / 4, Math.round(chars * (kind?.ratio ?? PER_CHARACTER)))
  return kind?.height ?? guess
}
function learn(guess: number, chars: number | undefined, height: number): void {
  let kind = measured.get(guess)
  if (kind === undefined) measured.set(guess, kind = { heights: [], ratios: [], height: undefined, ratio: undefined })
  const told = chars !== undefined && chars > 0
  const values = told ? kind.ratios : kind.heights
  values.push(told ? height / chars : height)
  if (values.length > SAMPLE) values.shift()
  // What the style expects counts as one row more: a first measured row far from the rest decides nothing alone.
  if (told) kind.ratio = middle([PER_CHARACTER, ...values])
  else kind.height = Math.round(middle([guess, ...values]))
}

/**
 * The heights rows had, kept between visits by page and by the key a row states (`row-key`), so a conversation opened
 * again has its real length at once. One record per page and window width in `localStorage`; the pages visited longest
 * ago are dropped.
 */
const KEPT = 'aeven.rows.2'
const KEPT_PAGES = 40
const WRITE_DELAY_MS = 2000
const pages = new Map<string, Map<string, number>>()
const changed = new Set<string>()
let writing: ReturnType<typeof setTimeout> | undefined
/** Records of a build that measured rows holding guesses: their heights are wrong, so they go. */
const KEPT_BEFORE = 'aeven.rows'
function forget(): void {
  let index: unknown
  // Only an index in another form fails to parse: its pages cannot be named, and the index itself still goes.
  try { index = JSON.parse(window.localStorage.getItem(KEPT_BEFORE) ?? 'null') } catch {}
  if (index === null) return
  if (Array.isArray(index)) for (const name of index) if (typeof name === 'string') window.localStorage.removeItem(name)
  window.localStorage.removeItem(KEPT_BEFORE)
}
function pageName(): string { return `${KEPT}.${String(Math.round(getEnv().width))}.${window.location.pathname}` }
function pageOf(name: string): Map<string, number> {
  let page = pages.get(name)
  if (page !== undefined) return page
  pages.set(name, page = new Map())
  let stored: unknown
  // Only a record another build wrote in another form fails to parse: it is replaced as rows are measured.
  try { stored = JSON.parse(window.localStorage.getItem(name) ?? '{}') } catch {}
  if (typeof stored === 'object' && stored !== null) for (const [key, height] of Object.entries(stored)) if (typeof height === 'number') page.set(key, height)
  return page
}
function remember(name: string, key: string, height: number): void {
  const page = pageOf(name)
  if (page.get(key) === height) return
  page.set(key, height)
  changed.add(name)
  writing ??= setTimeout(write, WRITE_DELAY_MS)
}
function write(): void {
  writing = undefined
  // Here and not as the module loads: the storage is filled after that.
  forget()
  let index: unknown
  // As above: an index in another form starts again.
  try { index = JSON.parse(window.localStorage.getItem(KEPT) ?? '[]') } catch {}
  let names = Array.isArray(index) ? index.filter(name => typeof name === 'string') : []
  for (const name of changed) {
    window.localStorage.setItem(name, JSON.stringify(Object.fromEntries(pages.get(name) ?? [])))
    names = [name, ...names.filter(other => other !== name)]
  }
  changed.clear()
  for (const old of names.splice(KEPT_PAGES)) { window.localStorage.removeItem(old); pages.delete(old) }
  window.localStorage.setItem(KEPT, JSON.stringify(names))
}
/** The key a row is remembered by: its own, or its place in a row that has one. */
function keyOf(element: DomElement, own: string | undefined): string | undefined {
  if (own !== 'index') return own
  for (let around = element.parentElement; around !== null; around = around.parentElement) if (around.rowKey !== undefined) return `${around.rowKey}>${String(element.first)}`
  return undefined
}

interface Row { readonly element: DomElement; shown: boolean; /** Asked to mount ahead of the reader, and not in yet. */ ahead: boolean; height: number | undefined; readonly stated: boolean; guess: number; chars: number | undefined; kept: boolean; readonly drop: number; show(next: boolean): void }

/** The windowed rows of one scroller. */
class Rows {
  private readonly rows = new Map<DomElement, Row>()
  private queued = false
  private opened = false
  constructor(private readonly scroller: DomElement) {
    scroller.addEventListener('scroll', this.move)
    scroller.contentListeners.add(this.queue)
    scroller.bring = this.bring
    scroller.fill = this.fill
    // A finger ends the travel: what is around it mounts first again.
    scroller.addEventListener('pointerdown', () => { this.way = undefined })
  }

  /** The rows a jump waits for, and what follows once they are in. */
  private brought: { readonly rows: Set<Row>; readonly then: () => void } | undefined
  private readonly arrive = (): void => {
    const then = this.brought?.then
    this.brought = undefined
    then?.()
  }
  private readonly bring = (by: number, last: number, then: () => void): void => {
    const frame = this.scroller.getBoundingClientRect()
    const top = frame.top + by - Math.max(0, last)
    const bottom = frame.bottom + by - Math.min(0, last)
    const rows = new Set<Row>()
    for (const { rows: listed, inner } of this.lists()) {
      if (inner) continue
      for (const row of listed) {
        const box = row.element.getBoundingClientRect()
        if (box.bottom < top || box.top > bottom) continue
        // Its pictures are wanted before the scroll that shows them is heard of.
        setFar(row.element, false)
        if (!row.shown) rows.add(row)
      }
    }
    flushRest()
    this.brought?.then()
    this.brought = undefined
    if (rows.size === 0) { then(); return }
    const brought = this.brought = { rows, then }
    for (const row of rows) { row.shown = true; row.show(true) }
    // A row that left meanwhile never comes in.
    setTimeout(() => { if (this.brought === brought) this.arrive() }, BRING_MS)
  }

  /** A travel to the end under way: the rows before it that are not in yet, the last one first, and where the native side last heard they are. */
  private way: { left: readonly Row[]; /** Whether its first scroll event has come. */ moves: boolean; /** Whether no scroll event came for {@link REST_MS}. */ rests: boolean; told: string; readonly tell: (holes: readonly number[]) => void } | undefined
  private readonly fill = (tell: (holes: readonly number[]) => void): { readonly holes: readonly number[]; readonly ms: number } => {
    const way = this.way = { left: [] as readonly Row[], moves: false, rests: false, told: '', tell }
    // Mounting waits for the travel's first scroll event: until the page has heard it, a change of height would put a
    // reader it takes to be at the end there at once.
    this.moved = performance.now()
    this.resting ??= setTimeout(this.rest, REST_MS)
    const holes = this.look()
    way.told = holes.join()
    const empty = holes.reduce((sum, edge, at) => at % 2 === 0 ? sum - edge : sum + edge, 0)
    return { holes, ms: empty / Math.max(this.scroller.clientHeight, 1) * LONGER_MS }
  }
  /**
   * Find the rows between the reader and the end that are not in. A long answer is a row whose blocks are rows of their
   * own, so one that is in can hold some that are not.
   * @returns the stretches of content they take, two with less than a screen between them as one.
   */
  private look(): number[] {
    const way = this.way
    const holes: number[] = []
    if (way === undefined) return holes
    const frame = this.scroller.getBoundingClientRect()
    const found: { readonly row: Row; readonly top: number; readonly bottom: number }[] = []
    for (const { rows } of this.lists()) {
      for (let at = rows.length - 1; at >= 0; at--) {
        const row = rows[at] as Row
        if (row.shown && !row.ahead) continue
        const { top, bottom } = row.element.getBoundingClientRect()
        if (bottom <= frame.top) break
        found.push({ row, top, bottom })
      }
    }
    found.sort((a, b) => b.top - a.top)
    way.left = found.map(({ row }) => row)
    const down = this.scroller.scrollTop - frame.top
    for (const { top, bottom } of found.reverse()) {
      if (bottom <= top) continue
      const last = holes.length - 1
      if (last > 0 && top + down - (holes[last] as number) < frame.height) holes[last] = Math.max(holes[last] as number, Math.round(bottom + down))
      else holes.push(Math.round(top + down), Math.round(bottom + down))
    }
    return holes
  }
  /** Look again, and tell the native side where rows are missing when that has changed. */
  private report(): void {
    const way = this.way
    if (way === undefined) return
    const holes = this.look()
    const told = holes.join()
    if (told === way.told) return
    way.told = told
    way.tell(holes)
  }
  private reporting = false
  /**
   * Mount the next rows of the way: what it ends on at once, then the ones next ahead of the reader, who had the rows
   * {@link BELOW_WITHIN} to begin with and does not catch up with them. What the reader has passed can stay out.
   */
  private mountWay(frame: { readonly bottom: number; readonly height: number }): void {
    const way = this.way
    if (way?.moves !== true || this.ahead.size > 0) return
    const waiting = way.left.filter(row => !row.shown)
    const end = frame.bottom + this.scroller.scrollHeight - this.scroller.clientHeight - this.scroller.scrollTop
    const landing = waiting.filter(row => row.element.getBoundingClientRect().bottom > end - LANDING * frame.height)
    const next = landing.length > 0 ? landing : waiting.filter(row => row.element.getBoundingClientRect().top > frame.bottom + frame.height / 2).slice(-ON_THE_WAY)
    for (const row of next) { row.ahead = true; this.ahead.add(row) }
    if (landing.length === 0) { startTransition(() => { for (const row of next) this.show(row, true) }); return }
    // Its pictures are wanted before the scroll that shows them is heard of.
    for (const row of landing) { setFar(row.element, false); this.show(row, true) }
    flushRest()
  }

  add(row: Row): () => void {
    this.rows.set(row.element, row)
    this.kept = undefined
    this.queue()
    return () => { this.rows.delete(row.element); this.kept = undefined; if (this.ahead.size > 0) this.queue() }
  }
  /**
   * The rows of each list in its order, kept between frames while the lists hold the same children: putting them
   * together anew on every frame of a scroll cost more the longer the conversation was.
   */
  private kept: readonly { readonly list: DomElement; readonly children: readonly DomElement[]; readonly count: number; readonly first: DomElement | undefined; readonly last: DomElement | undefined; readonly rows: readonly Row[]; readonly inner: boolean; readonly drop: number }[] | undefined
  /** {@link BELOW_WITHIN} where the scroller holds a conversation, whose list `keeps-rows`. */
  private below = 0
  private lists(): NonNullable<Rows['kept']> {
    const kept = this.kept
    if (kept?.every(({ list, children, count, first, last }) => { const now = list.children; return now === children && now.length === count && now[0] === first && now[now.length - 1] === last }) === true) return kept
    const lists = new Set<DomElement>()
    for (const row of this.rows.values()) if (row.element.parentElement !== null) lists.add(row.element.parentElement)
    this.below = [...lists].some(list => list.computedCss?.()['keeps-rows'] !== undefined) ? BELOW_WITHIN : 0
    return this.kept = [...lists].map((list) => {
      const children = list.children
      const rows = children.map(child => this.rows.get(child)).filter(row => row !== undefined)
      return { list, children, count: children.length, first: children[0], last: children[children.length - 1], rows, inner: this.inRow(list), drop: rows[0]?.drop ?? DROP_BEYOND }
    })
  }
  /** The rows of each list whose pictures hold their bitmaps, as last told to them. */
  private readonly close = new WeakMap<DomElement, { readonly from: number; readonly to: number; readonly rows: readonly Row[] }>()
  private moved = 0
  private resting: ReturnType<typeof setTimeout> | undefined
  private readonly move = (): void => {
    this.moved = performance.now()
    if (this.way !== undefined) { this.way.moves = true; this.way.rests = false }
    this.resting ??= setTimeout(this.rest, REST_MS)
    this.queue()
  }
  /** Look again once the scroll has stood still for {@link REST_MS}. */
  private readonly rest = (): void => {
    const left = REST_MS - (performance.now() - this.moved)
    this.resting = left > 0 ? setTimeout(this.rest, left) : undefined
    if (left > 0) return
    // Events that came while JavaScript was busy are heard after this: a travel is over when none has come by the next look.
    if (this.way?.rests === false) { this.way.rests = true; this.resting = setTimeout(this.rest, REST_MS); return }
    this.way = undefined
    this.queue()
  }
  private readonly queue = (): void => {
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => { this.queued = false; this.update() })
  }
  /** Mount the end of the list before it is painted: a conversation opens at its newest message, and grows there. */
  open(list: DomElement): void {
    // A list inside a row, as the blocks of a long answer are: the ones in reach of the reader mount, wherever that is.
    // Once for all the lists a commit brought.
    if (this.inRow(list)) {
      if (!this.reached) { this.reached = true; queueMicrotask(() => { this.reached = false }); this.update() }
      return
    }
    let filled = this.opened ? Infinity : 0
    this.opened = true
    const children = list.children
    for (let at = children.length - 1; at >= 0; at--) {
      const row = this.rows.get(children[at] as DomElement)
      if (row === undefined) continue
      // A height remembered from an earlier visit says how much the row fills, not that it is there.
      if (row.shown || (row.height !== undefined && (row.stated || filled === Infinity))) { if (filled === Infinity) return; continue }
      if (filled !== Infinity && filled >= getEnv().height * 1.2) return
      this.show(row, true)
      filled += row.height ?? row.guess
    }
  }
  private inRow(list: DomElement): boolean {
    for (let around: DomElement | null = list; around !== null && around !== this.scroller; around = around.parentElement) if (this.rows.has(around)) return true
    return false
  }
  private reached = false
  private updates = 0
  private settling = false
  /** Rows changed height: whoever holds the reader's place hears of it before the new layout is drawn. */
  settle(list: DomElement): void {
    this.queue()
    if (this.settling) return
    this.settling = true
    queueMicrotask(() => { this.settling = false; reportLayout(list) })
  }
  /**
   * @param element - a row.
   * @returns whether every row inside it has a height that was measured or stated. A row that holds a guess is no
   *   measure of itself: learned from, it would raise the guesses for the rows of its kind, and those its own height again.
   */
  whole(element: DomElement): boolean {
    for (const row of this.rows.values()) if (!row.shown && row.height === undefined && row.element !== element && element.contains(row.element)) return false
    return true
  }
  private show(row: Row, shown: boolean): void { if (row.shown !== shown) { row.shown = shown; row.show(shown) } }
  /** Rows mounting ahead of the reader that are not in yet. */
  private readonly ahead = new Set<Row>()
  /** A row's content came in or went. */
  landed(row: Row): void {
    row.ahead = false
    if (this.brought?.rows.delete(row) === true && this.brought.rows.size === 0) this.arrive()
    // A row that came in far from the reader had no view to rest when it was found far.
    if (row.element.far) { rest(row.element); flushRest() }
    if (this.ahead.delete(row) && this.ahead.size === 0) this.queue()
    // With the commit that changes it: the native side mounts that commit's layout first.
    if (this.way === undefined || this.reporting) return
    this.reporting = true
    queueMicrotask(() => { this.reporting = false; this.report() })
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
    // A row that left or was hidden on its way in is waited for no longer.
    for (const row of this.ahead) if (!row.shown || !this.rows.has(row.element)) { row.ahead = false; this.ahead.delete(row) }
    const frame = this.scroller.getBoundingClientRect()
    const screen = Math.max(frame.height, 1)
    if (frame.height === 0) return
    const lead = Math.max(-AHEAD_MOST * screen, Math.min(AHEAD_MOST * screen, this.lead()))
    const near: Row[] = []
    const out: Row[] = []
    const far: Row[] = []
    const still = performance.now() - this.moved >= REST_MS
    const sweep = this.updates++ % SWEEP_EVERY === 0 || still
    for (const { list, rows, inner, drop } of this.lists()) {
      // A list inside a row that is far from the reader has nothing to mount, and its row drops it whole.
      if (inner) { const around = list.getBoundingClientRect(); if (around.bottom < frame.top - screen * drop || around.top > frame.bottom + screen * Math.max(drop, this.below)) continue }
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
      const closeFrom = first(frame.top - screen * PICTURES_WITHIN + Math.min(0, lead))
      const closeTo = first(frame.bottom + screen * PICTURES_WITHIN + Math.max(0, lead))
      const close = this.close.get(list)
      if (close?.from !== closeFrom || close.to !== closeTo || close.rows !== rows) {
        this.close.set(list, { from: closeFrom, to: closeTo, rows })
        rows.forEach((row, at) => { setFar(row.element, at < closeFrom || at > closeTo) })
        flushRest()
      }
      if (still) {
        const outFrom = first(frame.top - screen * REST_WITHIN)
        const outTo = Math.min(first(frame.bottom + screen * Math.max(REST_WITHIN, this.below)), rows.length - 1)
        for (let at = outFrom; at <= outTo; at++) if ((at < from || at > to) && !(rows[at] as Row).shown) out.push(rows[at] as Row)
      }
      // Dropping what the reader left far behind can wait a few frames; finding it measures rows.
      if (!sweep || this.way !== undefined) continue
      const keepFrom = first(frame.top - screen * drop)
      const keepTo = first(frame.bottom + screen * Math.max(drop, this.below * 1.05))
      rows.forEach((row, at) => { if ((at < keepFrom || at > keepTo) && row.shown && !row.kept && row.height !== undefined) far.push(row) })
    }
    this.report()
    const travels = this.way !== undefined && this.way.left.length > 0
    let missing = near.filter(row => !row.shown || row.ahead)
    // With the reader's rows in, the ones further out follow while nothing moves.
    if (missing.length === 0) missing = out
    if (missing.length === 0 && far.length === 0 && !travels) return
    const away = missing.map((row) => { const { top, bottom } = row.element.getBoundingClientRect(); return { row, away: Math.max(frame.top - bottom, top - frame.bottom, 0) } }).sort((a, b) => a.away - b.away)
    const next: Row[] = []
    for (const { row, away: distance } of away) {
      // What the reader sees mounts at once, also a row that was on its way in.
      if (distance === 0) { row.shown = true; row.show(true) } else if (!travels && !row.shown && this.ahead.size === 0 && next.length < NEAREST) next.push(row)
    }
    if (travels) this.mountWay(frame)
    if (next.length > 0) {
      for (const row of next) { row.ahead = true; this.ahead.add(row) }
      startTransition(() => { for (const row of next) this.show(row, true) })
    }
    if (far.length > 0) startTransition(() => { for (const row of far) this.show(row, false) })
  }
}

function setFar(element: DomElement, far: boolean): void {
  if (element.far === far) return
  element.far = far
  rest(element)
  for (const listener of [...element.farListeners]) listener()
}

const toRest: number[] = []
const toWake: number[] = []

/** Queues a row's view for the native side: one that is far comes to rest, one that is near is shown again. */
function rest(element: DomElement): void {
  const tag = element.native?.__nativeTag
  if (typeof tag === 'number') (element.far ? toRest : toWake).push(tag)
}

function flushRest(): void {
  if (toRest.length === 0 && toWake.length === 0) return
  restViews(toRest.splice(0), toWake.splice(0))
}

/**
 * @param element - an element in a windowed list.
 * @returns whether a row around it is far from the reader, so that a picture in it holds no bitmap.
 */
export function useFar(element: DomElement): boolean {
  const [far, setIsFar] = useState(() => rowsAround(element).some(row => row.far))
  useLayoutEffect(() => {
    const rows = rowsAround(element)
    // Letting go can wait; a picture that comes near loads at once.
    const tell = (): void => { if (rows.some(row => row.far)) startTransition(() => { setIsFar(true) }); else setIsFar(false) }
    for (const row of rows) row.farListeners.add(tell)
    tell()
    return () => { for (const row of rows) row.farListeners.delete(tell) }
  }, [element])
  return far
}
function rowsAround(element: DomElement): DomElement[] {
  const rows: DomElement[] = []
  for (let around = element.parentElement; around !== null; around = around.parentElement) if (around.isRow) rows.push(around)
  return rows
}

const scrollers = new WeakMap<DomElement, Rows>()
/** The lists whose rows arrive in this commit. */
const opening = new Set<DomElement>()
/** Open a list once for all the rows a commit brings. */
function openSoon(rows: Rows, list: DomElement): void {
  if (opening.has(list)) return
  opening.add(list)
  queueMicrotask(() => { opening.delete(list); beforePaint(() => { rows.open(list) }) })
}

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
 * @param keeps - whether its content always stays mounted, as a card's that loads by itself: far from the reader such a
 *   row only rests, and its pictures let go of their bitmaps.
 * @param hidden - whether the row is not displayed.
 * @param stated - the height its style states, if it does.
 * @param guess - the height its style expects before the content was ever measured.
 * @param hint - what the row says of itself: `key` to remember its height by between visits, or `index` for its place
 *   in a row that has a key, and `chars`, how much text it holds.
 * @returns the height to hold while the content is not mounted, or undefined while it is.
 */
export function useRow(element: DomElement, around: DomElement, enabled: boolean, keeps: boolean, hidden: boolean, stated: number | undefined, guess: number, hint: { readonly key?: string | undefined; readonly chars?: number | undefined }): number | undefined {
  const [name] = useState(pageName)
  const key = enabled && stated === undefined ? keyOf(element, hint.key) : undefined
  element.rowKey = hint.key === 'index' ? undefined : key
  const [row] = useState<Row>(() => ({ element, shown: !enabled || keeps || (stated !== undefined && !hidden && unfolds(around)), ahead: false, height: stated ?? (key === undefined ? undefined : pageOf(name).get(key)), stated: stated !== undefined, guess, chars: hint.chars, kept: keeps, drop: stated === undefined ? DROP_BEYOND : DROP_LINE_BEYOND, show: () => {} }))
  const [shown, setShown] = useState(row.shown)
  row.show = setShown
  row.guess = guess
  row.chars = hint.chars
  const [folded, setFolded] = useState(hidden)
  if (folded !== hidden) {
    setFolded(hidden)
    // A row that is hidden drops its content: nothing else would, as it has no place among the rows any more.
    if (enabled && !keeps && hidden && shown) { row.shown = false; setShown(false) }
    if (enabled && !hidden && !shown && unfolds(around)) { row.shown = true; setShown(true) }
  }
  useLayoutEffect(() => {
    if (!enabled || hidden) return
    // Rows of a stated height that come in later mount by their place: one screenful at once is all such a list needs.
    if (stated === undefined) unfolding.delete(around)
    const rows = rowsOf(element)
    if (rows === undefined) { row.shown = true; setShown(true); return }
    const remove = rows.add(row)
    const measure = (_width: number, height: number): void => {
      if (keeps || !row.shown || !rows.whole(element)) return
      if (row.height === undefined) learn(row.guess, row.chars, height)
      row.height = height
      if (key !== undefined) remember(name, key, Math.round(height * 10) / 10)
    }
    // A row the reader tapped or held holds state of its own, such as an opened tool call: it stays. A finger that only
    // scrolls leaves none, and would keep a row with every stroke.
    const keep = (): void => { row.kept = true }
    element.layoutListeners.add(measure)
    element.addEventListener('tap', keep)
    element.addEventListener('contextmenu', keep)
    const list = element.parentElement
    // Runs once the whole list is in: a microtask still precedes the paint.
    if (list !== null) openSoon(rows, list)
    return () => { remove(); element.layoutListeners.delete(measure); element.removeEventListener('tap', keep); element.removeEventListener('contextmenu', keep) }
  }, [element, around, enabled, keeps, hidden, stated, row, key, name])
  const counted = useRef(shown)
  useLayoutEffect(() => {
    if (counted.current === shown) return
    counted.current = shown
    const rows = rowsOf(element)
    rows?.landed(row)
    if (element.parentElement !== null) rows?.settle(element.parentElement)
  }, [element, shown])
  element.skipped = enabled && !shown
  element.isRow = enabled
  return enabled && !shown ? row.height ?? expected(guess, hint.chars) : undefined
}

/**
 * The document the web client's code addresses: elements, events and observers backed by native views.
 *
 * Only what the client uses is here. Mounted elements answer geometry from their native view; `html` and `body` are plain
 * records whose attributes and variables feed the cascade, which is how the theme plugin restyles the app.
 */

import { canGlide, canSettle, canSettleAcross, glidePast, glideView, scrollAcross, scrollView, type Place } from '../../modules/motion'
import { invalidateStyles, matchesMedia, subscribeStyles, getEnv } from './env'
import { classesOf, matches, registerSheet, relevantAttributes, type Position, type StyleNode } from './sheet'
import { selectorOf } from './selector'
import { beforePaint } from './priority'
import { uncaught } from './uncaught'

type Listener = ((event: DomEvent) => void) | { handleEvent(event: DomEvent): void }
type ListenerOptions = boolean | { capture?: boolean; once?: boolean; signal?: AbortSignal; passive?: boolean } | undefined

/** One dispatched event, with the fields React handlers and DOM listeners read. */
export class DomEvent {
  target: DomNode | null = null
  currentTarget: unknown = null
  defaultPrevented = false
  stopped = false
  stoppedNow = false
  readonly timeStamp = performance.now()
  readonly bubbles: boolean
  readonly cancelable: boolean
  readonly isTrusted = false;
  [field: string]: unknown
  constructor(readonly type: string, init: Record<string, unknown> = {}) {
    const { bubbles, cancelable, ...fields } = init
    this.bubbles = bubbles === true
    this.cancelable = cancelable !== false
    Object.assign(this, fields)
  }
  get nativeEvent(): this { return this }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void { this.stopped = true }
  stopImmediatePropagation(): void { this.stopped = true; this.stoppedNow = true }
  isDefaultPrevented(): boolean { return this.defaultPrevented }
  isPropagationStopped(): boolean { return this.stopped }
  persist(): void {}
  composedPath(): DomNode[] {
    const path: DomNode[] = []
    for (let node = this.target; node !== null; node = node.parentElement) path.push(node)
    return path
  }
}

/** Listener registry shared by elements, the document and the window. */
export class DomTarget {
  private readonly listeners = new Map<string, { listener: Listener; capture: boolean; once: boolean; forget?: () => void }[]>()
  addEventListener(type: string, listener: Listener | null, options?: ListenerOptions): void {
    if (listener === null) return
    const capture = typeof options === 'boolean' ? options : options?.capture === true
    const signal = typeof options === 'object' ? options.signal : undefined
    if (signal?.aborted === true) return
    const list = this.listeners.get(type) ?? []
    if (list.some(entry => entry.listener === listener && entry.capture === capture)) return
    const abort = (): void => { this.removeEventListener(type, listener, capture) }
    list.push({ listener, capture, once: typeof options === 'object' && options.once === true, ...signal === undefined ? {} : { forget: () => { signal.removeEventListener('abort', abort) } } })
    this.listeners.set(type, list)
    signal?.addEventListener('abort', abort)
    this.listening(type)
  }
  removeEventListener(type: string, listener: Listener | null, options?: ListenerOptions): void {
    const capture = typeof options === 'boolean' ? options : options?.capture === true
    const list = this.listeners.get(type)
    const gone = list?.find(entry => entry.listener === listener && entry.capture === capture)
    if (list === undefined || gone === undefined) return
    gone.forget?.()
    this.listeners.set(type, list.filter(entry => entry !== gone))
  }
  /** Called when a listener arrives; elements use it to subscribe to native sources. */
  protected listening(_type: string): void {}
  hasListener(type: string): boolean { return (this.listeners.get(type)?.length ?? 0) > 0 }
  /** Run this target's listeners for one phase. */
  emit(event: DomEvent, capture: boolean): void {
    for (const entry of [...this.listeners.get(event.type) ?? []]) {
      if (entry.capture !== capture || event.stoppedNow) continue
      if (entry.once) this.removeEventListener(event.type, entry.listener, entry.capture)
      event.currentTarget = this
      try {
        if (typeof entry.listener === 'function') entry.listener.call(this as never, event)
        else entry.listener.handleEvent(event)
      } catch (error) { uncaught(error) }
    }
  }
  dispatchEvent(event: DomEvent): boolean {
    this.emit(event, true)
    this.emit(event, false)
    return !event.defaultPrevented
  }
}

/** Rewrites names, each one once: there are few, and every element is asked for them. */
function renamer(rewrite: (name: string) => string): (name: string) => string {
  const known = new Map<string, string>()
  return (name) => {
    let found = known.get(name)
    if (found === undefined) known.set(name, found = rewrite(name))
    return found
  }
}
const camel = renamer(name => name.replaceAll(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase()))
const kebab = renamer(name => name.replaceAll(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`))

/** Inline style as an object with both access forms; every write reports a change. */
function styleDeclaration(values: Record<string, string>, changed: () => void): CSSStyleDeclaration & Record<string, string> {
  const set = (name: string, value: string | null): void => {
    const key = name.startsWith('--') ? name : kebab(name)
    const next = value === null || value === '' ? undefined : String(value)
    if (values[key] === next) return
    if (next === undefined) delete values[key]
    else values[key] = next
    changed()
  }
  const methods: Record<string, unknown> = {
    setProperty: set,
    removeProperty: (name: string) => { const before = values[name] ?? ''; set(name, null); return before },
    getPropertyValue: (name: string) => values[name] ?? '',
  }
  return new Proxy(values, {
    get: (_target, name) => typeof name !== 'string' ? undefined : methods[name] ?? values[name.startsWith('--') ? name : kebab(name)] ?? '',
    set: (_target, name, value) => { set(name as string, value as string); return true },
  }) as never
}

/** The native view behind a mounted element. */
export interface NativeHandle {
  readonly __nativeTag?: number
  /** A scroller's offset in the layout `getBoundingClientRect` measures. */
  readonly scrollTop?: number
  /** Height of a scroller's content as laid out, known without waiting for its event. */
  readonly scrollHeight?: number
  readonly scrollWidth?: number
  getBoundingClientRect?(): { x: number; y: number; width: number; height: number }
  focus?(): void
  blur?(): void
  scrollTo?(options: { x?: number; y?: number; animated?: boolean }): void
  setNativeProps?(props: object): void
  setSelection?(start: number, end: number): void
  compareDocumentPosition?(other: unknown): number
}

const mounted = new Set<DomElement>()

/** Elements away from the place React's tree has for them. */
export const shifted = new Map<DomElement, Place>()

/** Tag of the element under construction, for a custom element's class, whose constructor takes none. */
let making = 'div'
const customs = new Map<string, new () => DomElement>()
/** The page's custom elements; one that needs a native view of its own has it registered under its tag (`natives`). */
const customElements = {
  get: (name: string) => customs.get(name),
  define: (name: string, element: new () => DomElement): void => { customs.set(name, element) },
}

/** Elements in tree order, with the index access of a browser's `NodeList`. */
export class DomList extends Array<DomElement> {
  /** @returns the element at `index`, or null past the end. */
  item(index: number): DomElement | null { return this[index] ?? null }
}

/**
 * An element's children in tree order.
 *
 * React mounts siblings in order and before their parent, so the first arrivals need no comparison. A child arriving at
 * a settled parent is placed by comparing native views, from the end, where most insertions land.
 */
/** Counts the views that arrived: a child without a view can only have got one since the count last changed. */
let arrived = 0
/** A view arrived for an element. */
export function noteArrived(): void { arrived++ }

class ChildList {
  private readonly list = new DomList()
  private readonly late = new Set<DomElement>()
  /** Children listed at the end because they had no view to compare, such as a row that has mounted nothing yet. */
  private readonly adrift = new Set<DomElement>()
  private coming: DomElement[] = []
  private places: Map<DomElement, number> | undefined
  /** Whether children were placed since the list was last compared with the views. */
  private unchecked = false
  /** Set once the parent itself has mounted. */
  settled = false

  constructor(private readonly parent: DomElement) {}

  get size(): number { return this.list.length + this.late.size }
  [Symbol.iterator](): Iterator<DomElement> { return [...this.ordered()][Symbol.iterator]() }

  /**
   * A child renders for the first time. Siblings render in order, so those before it are known before it is drawn.
   * @returns the children before it.
   */
  expect(child: DomElement): readonly DomElement[] {
    const before = [...this.list, ...this.coming]
    this.coming.push(child)
    return before
  }
  add(child: DomElement): void {
    this.coming = []
    if (this.late.has(child) || this.list.includes(child)) return
    if (this.settled && this.list.length > 0) this.late.add(child)
    else this.list.push(child)
    this.changed()
    if (treeObservers.size > 0) noteChild(this.parent, child, true)
  }
  delete(child: DomElement): void {
    this.adrift.delete(child)
    if (!this.late.delete(child)) {
      const at = this.list.indexOf(child)
      if (at < 0) return
      this.list.splice(at, 1)
    }
    this.changed()
    if (treeObservers.size > 0) noteChild(this.parent, child, false)
  }
  /** {@link arrived} when the children without a view were last looked at. */
  private looked = -1
  ordered(): DomList {
    // A child that has its view now is placed by it, like one that arrives. A long conversation holds hundreds of rows
    // without a view, and this is asked many times in every frame of a scroll: they are looked at when a view arrived.
    const look = this.looked !== arrived
    this.looked = arrived
    if (look) for (const child of this.adrift) {
      if (child.placed() === undefined) continue
      this.adrift.delete(child)
      this.list.splice(this.list.indexOf(child), 1)
      this.late.add(child)
    }
    if (this.late.size > 0) {
      for (const child of this.late) {
        const own = child.placed()
        if (own === undefined) this.adrift.add(child)
        // The list is in tree order: halving finds the place, skipping children without a view.
        let low = 0
        let high = own === undefined ? 0 : this.list.length
        while (low < high) {
          const middle = (low + high) >>> 1
          let near = middle
          let other = this.list[near]?.placed()
          while (other === undefined && near > low) other = this.list[--near]?.placed()
          // None before the middle has one: a commit takes a view away while it swaps it. The ones after it decide then,
          // and a child that stands before them stands before the ones without a view too, as earlier messages do.
          if (other === undefined) {
            near = middle
            while (other === undefined && near < this.list.length - 1) other = this.list[++near]?.placed()
            if (other !== undefined && ((other.compareDocumentPosition?.(own as NativeHandle) ?? 4) & 4) === 0) { high = low; continue }
          }
          if (other === undefined || ((other.compareDocumentPosition?.(own as NativeHandle) ?? 4) & 4) !== 0) low = Math.max(middle, near) + 1
          else high = near
        }
        this.list.splice(own === undefined ? this.list.length : low, 0, child)
      }
      this.late.clear()
      this.places = undefined
      this.unchecked = true
      if (this.settled) this.ask()
    }
    return this.list
  }
  /** Index of a child in tree order. */
  indexOf(child: DomElement): number {
    const list = this.ordered()
    this.places ??= new Map(list.map((entry, index) => [entry, index]))
    return this.places.get(child) ?? -1
  }
  /** The parent has mounted: every child it came with is in place. */
  settle(): void { this.settled = true; this.ask() }

  private changed(): void {
    this.places = undefined
    if (this.settled) this.ask()
  }
  /** Have the children look up their places again, together with everyone else's in this commit. */
  ask(): void {
    if (asking.size === 0) queueMicrotask(tell)
    asking.add(this)
  }
  /**
   * Put the list in the order of the views once the commit that brought children is over. A child placed during the
   * commit was compared with siblings whose views the commit was still swapping, and may stand anywhere.
   */
  private check(): void {
    this.ordered()
    this.unchecked = false
    const runs: { head: NativeHandle | undefined; run: DomElement[] }[] = []
    let sorted = true
    for (const child of this.list) {
      const head = child.placed()
      const last = runs.at(-1)
      if (head === undefined && last !== undefined) { last.run.push(child); continue }
      if (head !== undefined && last?.head !== undefined && ((last.head.compareDocumentPosition?.(head) ?? 4) & 4) === 0) sorted = false
      runs.push({ head, run: [child] })
    }
    if (sorted) return
    const first = runs[0]?.head === undefined ? runs.shift() : undefined
    runs.sort((a, b) => (((a.head as NativeHandle).compareDocumentPosition?.(b.head as NativeHandle) ?? 4) & 4) === 0 ? 1 : -1)
    this.list.splice(0, this.list.length, ...(first?.run ?? []), ...runs.flatMap(({ run }) => run))
    this.places = undefined
  }
  /** Children that may stand elsewhere now. */
  moved(): DomElement[] {
    if (this.unchecked) this.check()
    const gone = this.list.length + this.late.size === 0 || (this.parent.native === null && !this.parent.isConnected)
    return gone ? [] : this.ordered().filter(child => child.takePlace?.() === true)
  }
}
const asking = new Set<ChildList>()
/**
 * Every element takes its place first and is restyled after, outer ones before what they hold: a commit's elements
 * mount from the inside out, and restyling each level as it arrives would restyle all it holds once per level.
 */
function tell(): void {
  const lists = [...asking]
  asking.clear()
  const moved = lists.flatMap(list => list.moved()).map(element => ({ element, depth: depthOf(element) })).sort((a, b) => a.depth - b.depth)
  beforePaint(() => { for (const { element } of moved) element.replaced?.() })
}
function depthOf(element: DomElement): number {
  let depth = 0
  for (let node = element.parentElement; node !== null; node = node.parentElement) depth++
  return depth
}

/** Counts the changes that left elements behind, so that an element whose surroundings are known to be current is not asked again. */
const lateness = { current: 0 }

/** An element: mounted by the renderer, or created by client code. */
export class DomElement extends DomTarget {
  readonly nodeType = 1
  readonly attributes: Record<string, string> = {}
  /** Current React props of a mounted element, read when an event reaches it. */
  props: Record<string, unknown> = {}
  native: NativeHandle | null = null
  /** The view that draws the picture of an `img` whose own view is a box around it. */
  picture: NativeHandle | null = null
  /** Its style node as last set, which may lie under a style its parent had before; {@link node} is the current one. */
  held: StyleNode | undefined
  /** The style node the elements inside were last told of; another than {@link held} from its render until its effects ran. */
  passed: StyleNode | undefined
  /** Whether a change around it that cannot reach it is still to be taken over into {@link held}. */
  behind = false
  private follows = 0
  parentElement: DomElement | null = null
  readonly childElements = new ChildList(this)
  /** Re-reads this element's place among its siblings and tells whether it changed; set while a rule or a margin depends on it. */
  takePlace: (() => boolean) | undefined
  /** Restyles it after {@link takePlace} found it elsewhere. */
  replaced: (() => void) | undefined
  place: Position | undefined
  /** Pressed and focus-within bits its selectors see, set outside rendering. */
  flags = 0
  /** Its style node under a changed parent; set by the component that draws it. */
  nodeUnder: ((parent: StyleNode) => StyleNode) | undefined
  /** The styles its last render drew: its own, then its pseudo-elements'. */
  drawn: readonly unknown[] = []
  /** False on a drawing none of whose parts reads a custom property, so that a change of one leaves it as it is. */
  readsVars = true
  /** Where its items' first baselines meet, in a row that aligns by them. */
  baseline: number | undefined
  /** Re-render the host after an imperative change. */
  update: (() => void) | undefined
  readonly inlineStyle: Record<string, string> = {}
  readonly style = styleDeclaration(this.inlineStyle, () => { this.changed() })
  readonly layoutListeners = new Set<(width: number, height: number) => void>()
  layout = { width: 0, height: 0 }
  /** Width of the table column a cell stands in. */
  columnWidth: number | undefined
  scroll = { x: 0, y: 0, width: 0, height: 0 }
  /** The element whose native view scrolls for this one: itself, or a child drawn as its scrolling part. */
  scrollPart: DomElement | undefined
  /** Whether a box inside depends on this one being a view of its own. */
  solid = false
  /** Whether a blur in the `position: sticky` box before it shows this one on Android, which then draws as a layer of its own. */
  under = false
  /** Whether a blur in this `position: sticky` box shows the box after it on Android. */
  blursNext = false
  /** Whether its content is dropped while it is far from the reader; it still counts as having some. */
  skipped = false
  /** A row of a windowed list that is far from the reader: its pictures let go of their bitmaps. */
  far = false
  /** Whether the element is a row of a windowed list. */
  isRow = false
  /** `stands-aside`: a panel that is beside the window while it is closed. */
  isAside = false
  readonly farListeners = new Set<() => void>()
  /** The key a windowed row's height is remembered by, where it states one. */
  rowKey: string | undefined
  /** Its index among its siblings when it first rendered. */
  first = 0
  /** Told when the scrolling content changes size. */
  readonly contentListeners = new Set<() => void>()
  private text = ''
  /** Current text of a field. */
  fieldValue = ''
  selection = { start: 0, end: 0 }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  /** Opens or closes a `details` element; set by the component that draws it. */
  toggle: (() => void) | undefined;
  [field: string]: unknown

  /** Children the page made itself (`createElement`, then `append`), which React does not know. */
  made: readonly DomElement[] = []
  private plugged = false

  constructor(readonly localName: string = making) { super() }

  get node(): StyleNode | undefined {
    if (this.follows !== lateness.current) {
      const path: DomElement[] = []
      let last = -1
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- walks up from this element
      for (let at: DomElement | null = this; at !== null && at.follows !== lateness.current; at = at.parentElement) if (path.push(at) > 0 && at.behind) last = path.length - 1
      for (let at = path.length - 1; at >= 0; at--) { const element = path[at] as DomElement; if (at <= last) element.catchUp(); element.follows = lateness.current }
    }
    return this.held
  }
  set node(node: StyleNode | undefined) { this.held = node; this.behind = false; this.follows = lateness.current }
  /** Leave the elements inside with the style they have: a change here does not reach them, or not yet. */
  leaveBehind(): void {
    lateness.current++
    for (const child of this.childElements) child.behind = true
  }

  /** Tell a custom element and everything made inside it that it joined or left the page. */
  plug(on: boolean): void {
    if (this.plugged === on) return
    this.plugged = on
    const told = this[on ? 'connectedCallback' : 'disconnectedCallback']
    if (typeof told === 'function') (told as () => void).call(this)
    for (const child of this.made) child.plug(on)
  }

  get tagName(): string { return this.localName.toUpperCase() }
  get nodeName(): string { return this.tagName }
  get ownerDocument(): DomDocument { return document }
  get isConnected(): boolean { return this === document.documentElement || (this.parentElement?.isConnected ?? false) }
  get parentNode(): DomElement | null { return this.parentElement }
  get children(): DomList { return this.ordered() }
  get childNodes(): DomList { return this.ordered() }
  get firstElementChild(): DomElement | null { return this.ordered()[0] ?? null }
  get firstChild(): DomElement | null { return this.firstElementChild ?? (this.skipped ? new DomElement('span') : null) }
  get lastElementChild(): DomElement | null { return this.ordered().at(-1) ?? null }
  get childElementCount(): number { return this.childElements.size }
  get nextElementSibling(): DomElement | null { const near = this.parentElement?.childElements; return near?.ordered()[near.indexOf(this) + 1] ?? null }
  get previousElementSibling(): DomElement | null { const near = this.parentElement?.childElements; return near?.ordered()[near.indexOf(this) - 1] ?? null }

  private ordered(): DomList { return this.childElements.ordered() }
  /** A native view inside this element's place in the tree; a `display: contents` element has none of its own. */
  placed(): NativeHandle | undefined {
    if (this.native !== null && this.native !== undefined) return this.native.compareDocumentPosition === undefined ? undefined : this.native
    for (const child of this.childElements) { const found = child.placed(); if (found !== undefined) return found }
    return undefined
  }

  private changed(): void {
    if (this === document.documentElement || this === document.body) invalidateStyles()
    else this.update?.()
  }

  getAttribute(name: string): string | null {
    const own = this.attributes[name]
    if (own !== undefined) return own
    const value = name === 'class' ? this.props['className'] : this.props[name] ?? this.props[camel(name)]
    return value === undefined || value === null || typeof value === 'object' || typeof value === 'function' || (value === false && !/^(?:aria|data)-/u.test(name)) ? null : value === true && !/^(?:aria|data)-/u.test(name) ? '' : String(value)
  }
  hasAttribute(name: string): boolean { return this.getAttribute(name) !== null }
  setAttribute(name: string, value: string): void {
    if (this.attributes[name] === String(value)) return
    this.attributes[name] = String(value)
    // Hiding a far row that is hidden already changes nothing of it.
    if (name !== 'hidden' || !this.skipped || (this.drawn[0] as { display?: string } | undefined)?.display !== 'none') this.changed()
    noteAttribute(this, name)
  }
  removeAttribute(name: string): void {
    if (!(name in this.attributes)) return
    delete this.attributes[name]
    this.changed()
    noteAttribute(this, name)
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    const on = force ?? !this.hasAttribute(name)
    if (on) this.setAttribute(name, '')
    else this.removeAttribute(name)
    return on
  }
  get id(): string { return this.getAttribute('id') ?? '' }
  set id(value: string) { this.setAttribute('id', value) }
  get className(): string { return this.getAttribute('class') ?? '' }
  set className(value: string) { this.setAttribute('class', value) }
  get classList(): { add(...names: string[]): void; remove(...names: string[]): void; toggle(name: string, force?: boolean): boolean; contains(name: string): boolean } {
    const read = (): string[] => this.className.split(/\s+/u).filter(Boolean)
    const write = (names: string[]): void => { this.className = names.join(' ') }
    return {
      add: (...names) => { write([...new Set([...read(), ...names])]) },
      remove: (...names) => { write(read().filter(name => !names.includes(name))) },
      toggle: (name, force) => { const on = force ?? !read().includes(name); if (on) write([...new Set([...read(), name])]); else write(read().filter(entry => entry !== name)); return on },
      contains: name => read().includes(name),
    }
  }
  get dataset(): Record<string, string | undefined> {
    return new Proxy({}, {
      get: (_target, name) => this.getAttribute(`data-${kebab(String(name))}`) ?? undefined,
      set: (_target, name, value) => { this.setAttribute(`data-${kebab(String(name))}`, String(value)); return true },
      has: (_target, name) => this.hasAttribute(`data-${kebab(String(name))}`),
      deleteProperty: (_target, name) => { this.removeAttribute(`data-${kebab(String(name))}`); return true },
    })
  }

  append(...nodes: (DomElement | string)[]): void { for (const node of nodes) this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node) }
  prepend(...nodes: (DomElement | string)[]): void { const [first] = this.made; for (const node of nodes) this.insertBefore(typeof node === 'string' ? document.createTextNode(node) : node, first ?? null) }
  appendChild<T extends DomElement>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends DomElement>(child: T, before: DomElement | null): T {
    child.remove()
    child.parentElement = this
    const at = before === null ? -1 : this.made.indexOf(before)
    this.made = at < 0 ? [...this.made, child] : [...this.made.slice(0, at), child, ...this.made.slice(at)]
    if (child.localName !== '#text') this.childElements.add(child)
    this.update?.()
    if (this.isConnected) child.plug(true)
    return child
  }
  removeChild<T extends DomElement>(child: T): T { child.remove(); return child }
  replaceChildren(...nodes: (DomElement | string)[]): void { this.text = ''; for (const child of this.made) child.remove(); this.append(...nodes) }
  remove(): void {
    const parent = this.parentElement
    if (parent === null) return
    parent.childElements.delete(this)
    if (parent.made.includes(this)) { parent.made = parent.made.filter(child => child !== this); parent.update?.() }
    this.parentElement = null
    this.plug(false)
  }
  contains(other: DomElement | null): boolean {
    for (let node = other; node !== null; node = node.parentElement) if (node === this) return true
    return false
  }
  compareDocumentPosition(other: DomElement): number {
    if (this.contains(other)) return 20
    if (other.contains(this)) return 10
    return this.native?.compareDocumentPosition?.(other.native) ?? 0
  }
  matches(selector: string): boolean { return selectorOf(selector).some(test => matches(this, test)) }
  closest(selector: string): DomElement | null {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- walks up from this element
    for (let node: DomElement | null = this; node !== null; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
  querySelectorAll(selector: string): DomList { return this.find(selector, Infinity) }
  querySelector(selector: string): DomElement | null { return this.find(selector, 1)[0] ?? null }
  private find(selector: string, limit: number): DomList {
    const direct = /^\s*:scope\s*>/u.test(selector)
    const tests = selectorOf(selector.replaceAll(/:scope\s*>?\s*/gu, ''))
    const out = new DomList()
    const visit = (element: DomElement): void => {
      const list = element.ordered()
      for (let at = 0; at < list.length && out.length < limit; at++) {
        const child = list[at] as DomElement
        for (const test of tests) if (matches(child, test)) { out.push(child); break }
        if (!direct && child.childElements.size > 0) visit(child)
      }
    }
    visit(this)
    return out
  }

  // What selectors ask of an element (`Matchable`), read from it as it is now.
  get tag(): string { return this.localName }
  get classes(): readonly string[] { return classesOf(this.className) }
  get state(): number { return this.held?.state ?? 0 }
  get position(): Position | undefined { return this.held?.match.position }
  get parent(): DomElement | undefined { return this.parentElement ?? undefined }
  attribute(name: string): string | undefined { return this.getAttribute(name) ?? undefined }

  get textContent(): string { return this.text !== '' ? this.text : textOf(this.props['children']) + [...this.childElements].filter(child => this.props['children'] === undefined || child.props['children'] === undefined).map(child => child.textContent).join('') }
  set textContent(value: string) { this.text = value; this.update?.() }
  /** Text set on an element the page made. */
  get ownText(): string { return this.text }
  get innerText(): string { return this.textContent }
  get innerHTML(): string { return this.text }
  set innerHTML(value: string) { this.text = value }

  getBoundingClientRect(): DomRect {
    if (this === document.documentElement || this === document.body) return new DomRect(0, 0, getEnv().width, getEnv().height)
    const rect = this.native?.getBoundingClientRect?.()
    if (rect === undefined) return new DomRect(0, 0, 0, 0)
    let { x, y } = rect
    // React's tree does not know the places the compositor moved boxes to.
    if (shifted.size > 0) for (const [box, place] of shifted) {
      if (!box.contains(this)) continue
      const size = place.xPart === 0 && place.yPart === 0 ? undefined : box === this ? rect : box.native?.getBoundingClientRect?.()
      x += place.x + place.xPart * (size?.width ?? 0)
      y += place.y + place.yPart * (size?.height ?? 0)
    }
    // Its measurements hold the offset a scroller last reported to it, which a scroll set here has already left behind.
    for (let box = this.parentElement; box !== null; box = box.parentElement) {
      const part = box.scrollPart
      if (part === undefined || (part !== box && !part.contains(this))) continue
      const known = part.native?.scrollTop
      if (known !== undefined) y += known - box.scroll.y
    }
    return new DomRect(x, y, rect.width, rect.height)
  }
  getClientRects(): DomRect[] { const rect = this.getBoundingClientRect(); return rect.width === 0 && rect.height === 0 ? [] : [rect] }
  get offsetWidth(): number { return this.getBoundingClientRect().width }
  get offsetHeight(): number { return this.getBoundingClientRect().height }
  get clientWidth(): number { return this.offsetWidth }
  get clientHeight(): number { return this.offsetHeight }
  /** The nearest box a placed element is measured from; the slots' `display: contents` wrappers are none. */
  get offsetParent(): DomElement | null {
    let holder = this.parentElement
    while (holder?.parentElement != null && (holder.computedCss?.()['position'] ?? 'static') === 'static') holder = holder.parentElement
    return holder
  }
  get offsetTop(): number { return this.getBoundingClientRect().y - (this.parentElement?.getBoundingClientRect().y ?? 0) }
  get offsetLeft(): number { return this.getBoundingClientRect().x - (this.parentElement?.getBoundingClientRect().x ?? 0) }
  get scrollWidth(): number {
    const content = (this.scrollPart ?? this).native?.scrollWidth ?? 0
    return Math.max(content > 0 ? content : this.scroll.width, this.offsetWidth)
  }
  get scrollHeight(): number {
    const beside = this.scrollPart === undefined || this.scrollPart === this ? 0 : this.offsetHeight - this.scrollPart.offsetHeight
    // Asked for in the commit that mounted the content, before the scroller reported its size.
    const content = (this.scrollPart ?? this).native?.scrollHeight ?? 0
    return Math.max((content > 0 ? content : this.scroll.height) + beside, this.offsetHeight)
  }
  get scrollTop(): number { return this.scroll.y }
  set scrollTop(value: number) { this.scrollTo({ top: value }) }
  get scrollLeft(): number { return this.scroll.x }
  set scrollLeft(value: number) { this.scrollTo({ left: value }) }
  scrollTo(options: { top?: number; left?: number; behavior?: string } | number, y?: number): void {
    const { top = this.scroll.y, left = this.scroll.x, behavior } = typeof options === 'number' ? { left: options, top: y ?? 0, behavior: undefined } : options
    const y1 = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight))
    const x1 = Math.max(0, left)
    // Less than one screen pixel is no movement, and no movement fires no scroll event.
    const pixel = 1 / Number(window['devicePixelRatio'] ?? 1)
    if (Math.abs(y1 - this.scroll.y) < pixel && Math.abs(x1 - this.scroll.x) < pixel) return
    const by = y1 - this.scroll.y
    if (behavior === 'smooth') { this.glide(y1, x1, by); return }
    this.scroll.y = y1
    this.scroll.x = x1
    const part = this.scrollPart ?? this
    const content = part.native?.scrollHeight ?? 0
    // Every offset takes this one way, so a newer one replaces one that still waits.
    if (canSettle && by !== 0 && part.native?.__nativeTag !== undefined && content > 0) {
      // It belongs to a layout that is not on screen yet: it is applied with that layout, and until then a movement
      // the reader makes adds to it. The top is a place of its own, wherever the page before this one had scrolled to.
      const waits = y1 > 0 && Math.abs(content - this.scroll.height) > 1
      // The top of a page that has nothing to scroll yet is not its end: it stays at its top as it fills.
      const floor = y1 > 0 && y1 >= this.scrollHeight - this.clientHeight - 1
      this.owed = waits ? { by: (this.owed?.by ?? 0) + by, content } : undefined
      this.atEnd = floor
      if (floor || !waits) this.staysAtEnd = floor
      scrollView(part.native.__nativeTag, floor || !waits || this.keepsRows ? y1 : null, by, content)
      return
    }
    this.owed = undefined
    // The content that makes room for this offset may not be on screen yet.
    if (canSettleAcross && x1 > 0 && by === 0 && part.native?.__nativeTag !== undefined) scrollAcross(part.native.__nativeTag, x1, this.scrollWidth)
    else part.native?.scrollTo?.({ x: this.scroll.x, y: this.scroll.y, animated: false })
  }
  /** Travel to an offset on the UI thread; the position here follows from its events. */
  private glide(top: number, left: number, by: number): void {
    const room = this.clientHeight
    const floor = top >= this.scrollHeight - room - 1
    const tag = (this.scrollPart ?? this).native?.__nativeTag
    if (canGlide && tag !== undefined && left === this.scroll.x) {
      const travel = (to: number, over: number, holes?: readonly number[], longer?: number): void => {
        this.owed = undefined
        this.staysAtEnd = floor
        glideView(tag, to, floor, over, holes, longer)
      }
      // To the end it goes through every screen: the rows on the way mount while it travels.
      if (floor && by > 0 && this.fill !== undefined) {
        const { holes, ms } = this.fill((now) => { glidePast(tag, now) })
        travel(top, by, holes, ms)
        return
      }
      if (this.bring === undefined || Math.abs(by) <= 2 * room) { travel(top, by); return }
      // Rows on a long way are not mounted and would pass as empty screens, and mounting them moves the place it goes to:
      // what the travel ends on is mounted first, and the travel starts close to it.
      const last = Math.sign(by) * 1.5 * room
      this.bring(by, last, () => {
        const end = floor ? this.scrollHeight - room : top
        // At once, whatever layout is still on its way: the travel starts from here.
        this.owed = undefined
        this.scroll.y = end - last
        ;(this.scrollPart ?? this).native?.scrollTo?.({ x: this.scroll.x, y: end - last, animated: false })
        requestAnimationFrame(() => { travel(floor ? this.scrollHeight - room : end, last) })
      })
      return
    }
    const go = (): void => { (this.scrollPart ?? this).native?.scrollTo?.({ x: left, y: floor ? this.scrollHeight - this.clientHeight : top, animated: true }) }
    if (Math.abs(by) <= 2 * room) { go(); return }
    // Rows on a long way are not mounted, and their heights would move the end while it travels: it starts close to it.
    this.scrollTo({ top: top - Math.sign(by) * 1.5 * room })
    setTimeout(go, 48)
  }
  /**
   * Set by a scroller's windowed rows: mounts the rows a jump of `by` points lands on, with the `last` points before
   * them, then calls `then`.
   */
  bring: ((by: number, last: number, then: () => void) => void) | undefined
  /**
   * Set by a scroller's windowed rows: mounts the rows between here and the content's end while a travel to it is under
   * way, those it ends on first.
   * @returns the stretches without rows yet, as the top and bottom of each in the content, and in how many milliseconds
   *   they are expected to have them; `tell` is given the stretches again whenever they change.
   */
  fill: ((tell: (holes: readonly number[]) => void) => { readonly holes: readonly number[]; readonly ms: number }) | undefined
  /** A scroll waiting for its layout to reach the screen: events before that state offsets without it. */
  owed: { readonly by: number; readonly content: number } | undefined
  /** Take the offset the native scroller reports. */
  scrolled(offset: { readonly x: number; readonly y: number }, size: { readonly width: number; readonly height: number }): void {
    // The layout arrives before the scroll it brings: an event between the two still states the offset without it.
    if (this.owed !== undefined && Math.abs(size.height - this.owed.content) <= 1
      && (Math.abs(offset.y - this.scroll.y) <= 2 || Math.abs(offset.y + this.owed.by - this.scroll.y) > 2)) this.owed = undefined
    this.scroll = { x: offset.x, y: offset.y + (this.owed?.by ?? 0), width: size.width, height: size.height }
    this.atEnd = this.scroll.y >= size.height - (this.scrollPart ?? this).offsetHeight - 2
  }
  /** Whether the native side moves this scroller along with its rows: a place then holds whatever changed above it. */
  keepsRows = false
  /** Whether this scroller was last sent to its end, where the native side keeps it, and is still there. */
  private staysAtEnd = false
  private atEnd = false
  /** How much further the native side has scrolled to stay at the end than it has reported. */
  get ahead(): number { return this.staysAtEnd && this.atEnd ? Math.max(0, this.scrollHeight - this.clientHeight - this.scroll.y) : 0 }
  scrollBy(options: { top?: number; left?: number; behavior?: string }): void {
    this.scrollTo({ ...options, top: this.scroll.y + (options.top ?? 0), left: this.scroll.x + (options.left ?? 0) })
  }
  scrollIntoView(options?: { block?: string; inline?: string; behavior?: string } | boolean): void {
    const { block = 'start', inline = 'nearest', behavior } = typeof options === 'object' ? options : {}
    // Text inside a line has no box of its own natively: the line's text box stands for it.
    let boxed: DomElement = this
    while (boxed.getClientRects().length === 0 && boxed.parentElement !== null) boxed = boxed.parentElement
    const seat = boxed.getBoundingClientRect()
    const mine = this.computedCss?.() ?? {}
    const margin = (side: 'top' | 'right' | 'bottom' | 'left'): number => Number.parseFloat(mine[`scroll-margin-${side}`] ?? '') || 0
    const own = { x: seat.x - margin('left'), y: seat.y - margin('top'), width: seat.width + margin('left') + margin('right'), height: seat.height + margin('top') + margin('bottom') }
    /** Where a scroller goes along one axis: where it is when `nearest` finds the element in view. */
    const goal = (how: string, now: number, from: number, size: number, start: number, room: number): number => {
      if (how === 'nearest' && from >= start && from + size <= start + room) return now
      const offset = from - start + now
      return how === 'center' ? offset - (room - size) / 2 : how === 'end' || (how === 'nearest' && from > start) ? offset - room + size : offset
    }
    for (let box = this.parentElement; box !== null; box = box.parentElement) {
      if (box.scrollPart === undefined) continue
      // Asked for in the commit that draws it: there is no place to scroll to before the first layout.
      if (box.scroll.width === 0) {
        const again = (): void => { box.contentListeners.delete(again); if (this.isConnected) this.scrollIntoView(options) }
        box.contentListeners.add(again)
        return
      }
      const outer = box.getBoundingClientRect()
      const css = box.computedCss?.() ?? {}
      const pad = (side: 'top' | 'right' | 'bottom' | 'left'): number => Number.parseFloat(css[`scroll-padding-${side}`] ?? '') || 0
      const frame = { x: outer.x + pad('left'), y: outer.y + pad('top'), width: outer.width - pad('left') - pad('right'), height: outer.height - pad('top') - pad('bottom') }
      const rises = box.scrollHeight > box.clientHeight
      const top = rises ? goal(block, box.scroll.y, own.y, own.height, frame.y, frame.height) : box.scroll.y
      const left = box.scrollWidth > box.clientWidth ? Math.min(goal(inline, box.scroll.x, own.x, own.width, frame.x, frame.width), box.scrollWidth - box.clientWidth) : box.scroll.x
      box.scrollTo({ top, left, ...behavior === undefined ? {} : { behavior } })
      if (rises) return
    }
  }

  focus(): void {
    const before = document.activeElement
    if (this.native?.focus !== undefined && (this.localName === 'input' || this.localName === 'textarea')) this.native.focus()
    else if (this.props['contenteditable'] !== true) {
      if (!this.takesFocus()) return
      // The keyboard leaves with the focus. Between two text fields the system moves it itself.
      if (before !== this) before?.native?.blur?.()
    }
    document.activeElement = this
  }
  /** Whether a browser gives this element the focus when asked. */
  private takesFocus(): boolean {
    if (this.disabled) return false
    return /^(?:button|input|select|textarea|summary|iframe)$/u.test(this.localName) || (this.localName === 'a' && this.hasAttribute('href')) || this.hasAttribute('tabindex') || this.props['tabIndex'] !== undefined
  }
  blur(): void { this.native?.blur?.(); if (document.activeElement === this) document.activeElement = document.body }
  click(): void { dispatch(this, new DomEvent('click', { bubbles: true, detail: 0, button: 0 })) }
  select(): void { this.setSelectionRange(0, this.fieldValue.length) }
  setSelectionRange(start: number, end: number): void {
    this.selection = { start, end }
    this.native?.setSelection?.(start, end)
    // A field that is still taking the focus puts its caret at the end once it has it, after this call.
    this.rangeOnFocus = document.activeElement === this ? undefined : { start, end }
  }
  /** A range asked for before the field had the focus, which the field takes as it gets it. */
  rangeOnFocus: { readonly start: number; readonly end: number } | undefined
  get selectionStart(): number { return this.selection.start }
  set selectionStart(value: number) { this.setSelectionRange(value, Math.max(value, this.selection.end)) }
  get selectionEnd(): number { return this.selection.end }
  set selectionEnd(value: number) { this.setSelectionRange(Math.min(value, this.selection.start), value) }
  get value(): string { return this.fieldValue }
  set value(value: string) { this.fieldValue = value; this.native?.setNativeProps?.({ text: value }) }
  get disabled(): boolean { return this.hasAttribute('disabled') }
  /** A checkbox's own state, while no `checked` prop decides it. */
  private ticked: boolean | undefined
  private partly = false
  get checked(): boolean { return this.ticked ?? (this.props['checked'] === true || (this.props['checked'] === undefined && this.props['defaultChecked'] === true)) }
  set checked(value: boolean) { if (value !== this.checked) { this.ticked = value; this.update?.() } }
  get indeterminate(): boolean { return this.partly }
  set indeterminate(value: boolean) { if (value !== this.partly) { this.partly = value; this.update?.() } }
  /** Turn a checkbox or pick a radio, as a press does; a `checked` prop decides again once its owner has heard. */
  turn(): void {
    if (this.disabled || (this.getAttribute('type') === 'radio' && this.checked)) return
    this.ticked = !this.checked
    this.partly = false
    dispatch(this, new DomEvent('input', { bubbles: true }))
    dispatch(this, new DomEvent('change', { bubbles: true }))
    if (this.props['checked'] !== undefined) this.ticked = undefined
    this.update?.()
  }
  get href(): string { const own = this.getAttribute('href'); return own === null ? '' : addressOf(own) }
  set href(value: string) { this.setAttribute('href', value) }
  get download(): string { return this.getAttribute('download') ?? '' }
  set download(value: string) { this.setAttribute('download', value) }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  hasPointerCapture(): boolean { return false }

  /** Web animations play as native CSS motion instead; callers only wait for the end. */
  animate(_frames: unknown, options?: number | { duration?: number }): { finished: Promise<void>; onfinish: (() => void) | null; oncancel: (() => void) | null; cancel(): void; finish(): void; addEventListener(type: string, listener: () => void): void } {
    const duration = typeof options === 'number' ? options : options?.duration ?? 0
    const listeners = new Set<() => void>()
    let settle: () => void = () => {}
    const finished = new Promise<void>((resolve) => { settle = resolve })
    const animation = {
      finished, onfinish: null as (() => void) | null, oncancel: null as (() => void) | null,
      cancel: () => { clearTimeout(timer) }, finish: () => { clearTimeout(timer); end() },
      addEventListener: (type: string, listener: () => void) => { if (type === 'finish') listeners.add(listener) },
    }
    const end = (): void => { settle(); animation.onfinish?.(); listeners.forEach((listener) => { listener() }) }
    const timer = setTimeout(end, duration)
    return animation
  }
  /** The animations the element's current style plays, one entry each; the client only asks whether there are any. */
  getAnimations(): object[] {
    const css = this.computedCss?.() ?? {}
    const text = css['animation'] ?? css['animation-name'] ?? 'none'
    return text === 'none' ? [] : [{ animationName: text }]
  }

  override dispatchEvent(event: DomEvent): boolean { return dispatch(this, event) }
  protected override listening(type: string): void { if (type === 'transitionend' || type === 'animationend') this.update?.() }
}
export type DomNode = DomElement

export class DomRect {
  constructor(readonly x = 0, readonly y = 0, readonly width = 0, readonly height = 0) {}
  get left(): number { return this.x }
  get top(): number { return this.y }
  get right(): number { return this.x + this.width }
  get bottom(): number { return this.y + this.height }
  toJSON(): object { return { x: this.x, y: this.y, width: this.width, height: this.height } }
}

function textOf(children: unknown): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map(textOf).join('')
  const props = (children as { props?: { children?: unknown; dangerouslySetInnerHTML?: { __html?: string } } } | null | undefined)?.props
  return props === undefined ? '' : textOf(props.children) + (props.dangerouslySetInnerHTML?.__html?.replaceAll(/<[^>]*>/gu, '') ?? '')
}

const HANDLERS: Readonly<Record<string, string>> = {
  click: 'onClick', pointerdown: 'onPointerDown', pointerup: 'onPointerUp', pointermove: 'onPointerMove', pointercancel: 'onPointerCancel',
  mousedown: 'onMouseDown', mouseup: 'onMouseUp', touchstart: 'onTouchStart', touchmove: 'onTouchMove', touchend: 'onTouchEnd', touchcancel: 'onTouchCancel',
  contextmenu: 'onContextMenu', keydown: 'onKeyDown', keyup: 'onKeyUp', input: 'onInput', change: 'onChange', focus: 'onFocus', blur: 'onBlur',
  focusin: 'onFocus', focusout: 'onBlur', scroll: 'onScroll', transitionend: 'onTransitionEnd', animationend: 'onAnimationEnd', submit: 'onSubmit',
  load: 'onLoad', error: 'onError', select: 'onSelect', paste: 'onPaste', dblclick: 'onDoubleClick', beforeinput: 'onBeforeInput', pointerleave: 'onPointerLeave',
  toggle: 'onToggle', play: 'onPlay', playing: 'onPlaying', pause: 'onPause', ended: 'onEnded', timeupdate: 'onTimeUpdate', durationchange: 'onDurationChange', loadedmetadata: 'onLoadedMetadata',
  loadeddata: 'onLoadedData', canplay: 'onCanPlay', waiting: 'onWaiting', seeking: 'onSeeking', seeked: 'onSeeked', volumechange: 'onVolumeChange', ratechange: 'onRateChange', progress: 'onProgress', loadstart: 'onLoadStart',
}

/** Send an event through capture listeners, the element path with its React handlers, then the document and window. */
export function dispatch(target: DomElement, event: DomEvent): boolean {
  event.target = target
  const path: DomElement[] = []
  for (let node: DomElement | null = target; node !== null; node = node.parentElement) path.push(node)
  const handler = HANDLERS[event.type]
  const call = (element: DomElement, name: string): void => {
    const callback = element.props[name]
    if (typeof callback !== 'function') return
    if (element.props['disabled'] === true && /^on(?:Click|Pointer|Mouse)/u.test(name)) return
    event.currentTarget = element
    try { (callback as (event: DomEvent) => void)(event) } catch (error) { uncaught(error) }
  }
  window.emit(event, true)
  document.emit(event, true)
  for (const element of [...path].reverse()) {
    if (event.stopped) break
    element.emit(event, true)
    if (handler !== undefined) call(element, `${handler}Capture`)
  }
  for (const element of path) {
    if (event.stopped) break
    element.emit(event, false)
    // React listens at the page's root, which an event a listener of the element stopped does not reach.
    if (handler !== undefined && !event.stopped) call(element, handler)
    if (!event.bubbles) break
  }
  if (!event.stopped && event.bubbles) { document.emit(event, false); window.emit(event, false) }
  if (event.type === 'click' && !event.defaultPrevented) defaultClick(target)
  return !event.defaultPrevented
}

const change = (field: DomElement): void => { dispatch(field, new DomEvent('input', { bubbles: true })); dispatch(field, new DomEvent('change', { bubbles: true })) }

/** What a browser does with an unhandled click: submit a form, follow a link, or reach a label's field. */
function defaultClick(target: DomElement): void {
  for (let node: DomElement | null = target; node !== null; node = node.parentElement) {
    if (node.localName === 'button') {
      const form = node.closest('form')
      if (form !== null && (node.getAttribute('type') ?? 'submit') === 'submit' && !node.disabled) dispatch(form, new DomEvent('submit', { bubbles: true }))
      return
    }
    const href = node.localName === 'a' ? node.getAttribute('href') : null
    if (href !== null) {
      if (node.hasAttribute('download')) window.saveFile?.(node.href, node.download)
      else if (href.startsWith('#')) window.location.hash = href
      else window.open(node.href)
      return
    }
    if (node.localName === 'summary') { node.closest('details')?.toggle?.(); return }
    if (node.localName === 'input') {
      const type = node.getAttribute('type')
      if (type === 'checkbox' || type === 'radio') node.turn()
      if (type === 'file' && !node.disabled) {
        const field = node
        window.pickFiles?.(field.getAttribute('accept') ?? '', field.hasAttribute('multiple')).then((files) => {
          if (files.length === 0) return
          field['files'] = files
          change(field)
        }, (error: unknown) => { console.warn('[files]', error) })
        return
      }
      if (type === 'checkbox' || type === 'radio') return
    }
    if (node.localName === 'label') {
      const field = node.querySelector('input') ?? node.querySelector('textarea')
      if (field !== null && field !== target) { if (/^(?:checkbox|radio)$/u.test(field.getAttribute('type') ?? '') || field.getAttribute('type') === 'file') field.click(); else field.focus() }
      return
    }
  }
}

/** The document singleton. */
/** Children above which a list is searched by halves. */
const LONG_LIST = 24

export class DomDocument extends DomTarget {
  readonly documentElement = new DomElement('html')
  readonly head = new DomElement('head')
  readonly body = new DomElement('body')
  activeElement: DomElement | null = this.body
  title = 'Æven'
  visibilityState: 'visible' | 'hidden' = 'visible'
  readonly fullscreenElement = null
  readonly designMode = 'off'
  readonly readyState = 'complete'
  readonly nodeType = 9
  cookie = ''
  constructor() {
    super()
    for (const child of [this.head, this.body]) { child.parentElement = this.documentElement; this.documentElement.childElements.add(child) }
  }
  get hidden(): boolean { return this.visibilityState === 'hidden' }
  get baseURI(): string { return window.location.origin + '/' }
  get defaultView(): DomWindow { return window }
  hasFocus(): boolean { return this.visibilityState === 'visible' }
  createElement(tag: string): DomElement {
    const name = tag.toLowerCase()
    const custom = customs.get(name)
    if (custom === undefined) return new DomElement(name)
    making = name
    return new custom()
  }
  createElementNS(_space: string, tag: string): DomElement { return new DomElement(tag) }
  createTextNode(text: string): DomElement { const node = new DomElement('#text'); node.textContent = text; return node }
  querySelector(selector: string): DomElement | null { return this.documentElement.matches(selector) ? this.documentElement : this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): DomList { return this.documentElement.querySelectorAll(selector) }
  getElementById(id: string): DomElement | null {
    for (const element of mounted) if (element.id === id) return element
    for (const element of [...this.head.childElements, ...this.body.childElements]) if (element.id === id) return element
    return null
  }
  /**
   * Elements under a point, topmost first.
   *
   * Descends only through boxes that hold the point, and finds the row of a long list by halving it, so a long
   * conversation costs a few measurements instead of one per mounted element.
   */
  elementsFromPoint(x: number, y: number): DomElement[] {
    const out: DomElement[] = []
    const visit = (element: DomElement, rect: DomRect): void => {
      const css = element.computedCss?.() ?? {}
      if (css['display'] === 'none') return
      const boxless = css['display'] === 'contents'
      const holds = !boxless && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
      if (!holds && !boxless && rect.width > 0 && rect.height > 0) return
      const { children } = element
      const stacked = children.length > LONG_LIST && !(css['flex-direction'] ?? 'column').startsWith('row') && css['display'] !== 'grid'
      let from = children.length - 1
      let rects: Map<number, DomRect> | undefined
      if (stacked) {
        // Rows follow each other down the page: the last one starting above the point is the one that can hold it.
        rects = new Map()
        let low = 0
        while (low < from) {
          const middle = (low + from + 1) >>> 1
          let at = middle
          let box = (children[at] as DomElement).getBoundingClientRect()
          while (box.height === 0 && at < from) box = (children[++at] as DomElement).getBoundingClientRect()
          rects.set(at, box)
          if (box.height > 0 && box.top <= y) low = at
          else from = middle - 1
        }
      }
      for (let index = from; index >= 0; index--) {
        const child = children[index] as DomElement
        const box = rects?.get(index) ?? child.getBoundingClientRect()
        visit(child, box)
        if (stacked && box.height > 0) break
      }
      if (holds && css['pointer-events'] !== 'none') out.push(element)
    }
    visit(this.documentElement, this.documentElement.getBoundingClientRect())
    return out
  }
  elementFromPoint(x: number, y: number): DomElement | null { return this.elementsFromPoint(x, y)[0] ?? null }
  execCommand(): boolean { return false }
  getSelection(): null { return null }
}

/** Synchronous storage over a map the app loads before boot and writes through to disk. */
export class DomStorage {
  private readonly values = new Map<string, string>()
  write: ((key: string, value: string | null) => void) | undefined
  hydrate(entries: Iterable<readonly [string, string | null]>): void { for (const [key, value] of entries) if (value !== null) this.values.set(key, value) }
  get length(): number { return this.values.size }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null }
  getItem(key: string): string | null { return this.values.get(key) ?? null }
  setItem(key: string, value: string): void { this.values.set(key, String(value)); this.write?.(key, String(value)) }
  removeItem(key: string): void { this.values.delete(key); this.write?.(key, null) }
  clear(): void { for (const key of [...this.values.keys()]) this.removeItem(key) }
}

/** An address that loads nothing. */
const NOWHERE = 'data:,'
/**
 * The whole address an `href` or `src` names.
 * @param text - The address as written, relative to the page's or whole.
 * @returns The whole address, or one whose loading fails when the text is no address, as in a browser.
 */
export function addressOf(text: string): string {
  try { return new URL(text, window.location.href).href } catch { /* Only a malformed address is refused. */ return NOWHERE }
}

/**
 * The id a fragment names.
 * @param fragment - The fragment without its `#`, percent-encoded as the address holds it.
 * @returns The decoded id, or the fragment itself when it is not valid percent-encoding.
 */
function fragmentId(fragment: string): string {
  try { return decodeURIComponent(fragment) } catch { /* A lone `%` is no encoding: the id is the fragment as written. */ return fragment }
}

/** The address of the view, as the web client's router keeps it in the URL. */
class DomLocation {
  private url = new URL('https://chat.aeven.io/')
  get href(): string { return this.url.href }
  set href(value: string) { this.assign(value) }
  get origin(): string { return `${this.url.protocol}//${this.url.host}` }
  get protocol(): string { return this.url.protocol }
  get host(): string { return this.url.host }
  get hostname(): string { return this.url.hostname }
  get port(): string { return this.url.port }
  get pathname(): string { return this.url.pathname }
  get search(): string { return this.url.search }
  get hash(): string { return this.url.hash }
  /** Also scrolls to the element the fragment names, as a browser does. */
  set hash(value: string) {
    this.move(new URL(value.startsWith('#') ? value : `#${value}`, this.url.href))
    const id = this.hash.slice(1)
    if (id !== '') (document.getElementById(id) ?? document.getElementById(fragmentId(id)))?.scrollIntoView()
  }
  /** Point the location somewhere without an event. */
  move(next: URL): void { this.url = next }
  assign(value: string): void {
    const next = new URL(value, this.url.href)
    if (next.host !== this.url.host) { window.open(next.href); return }
    // A page that has left its session cannot go on as the same document: the address is loaded anew, as in a browser.
    if (window.left?.() === true) { window.history.replaceState(null, '', next.href); window.reload?.(); return }
    window.history.pushState(null, '', next.href)
    window.dispatchEvent(new DomEvent('popstate', { state: null }))
  }
  replace(value: string): void { this.assign(value) }
  reload(): void { window.reload?.() }
  toString(): string { return this.href }
}

class DomHistory {
  private readonly entries: { state: unknown; url: string }[] = [{ state: null, url: 'https://chat.aeven.io/' }]
  private at = 0
  scrollRestoration = 'auto'
  get state(): unknown { return this.entries[this.at]?.state ?? null }
  get length(): number { return this.entries.length }
  get canGoBack(): boolean { return this.at > 0 }
  pushState(state: unknown, _title: string, url?: string | URL | null): void {
    const next = new URL(url ?? window.location.href, window.location.href)
    this.entries.splice(this.at + 1, this.entries.length, { state, url: next.href })
    this.at++
    window.location.move(next)
  }
  replaceState(state: unknown, _title: string, url?: string | URL | null): void {
    const next = new URL(url ?? window.location.href, window.location.href)
    this.entries[this.at] = { state, url: next.href }
    window.location.move(next)
  }
  go(delta: number): void {
    const entry = this.entries[this.at + delta]
    if (entry === undefined || delta === 0) return
    this.at += delta
    window.location.move(new URL(entry.url))
    setTimeout(() => { window.dispatchEvent(new DomEvent('popstate', { state: entry.state })) }, 0)
  }
  back(): void { this.go(-1) }
  forward(): void { this.go(1) }
}

export class LayoutObserver {
  private readonly stops = new Map<DomElement, () => void>()
  constructor(private readonly callback: (entries: unknown[], observer: LayoutObserver) => void) {}
  observe(target: DomElement): void {
    if (this.stops.has(target)) return
    const report = (width: number, height: number): void => {
      const box = [{ inlineSize: width, blockSize: height }]
      this.callback([{ target, contentRect: new DomRect(0, 0, width, height), borderBoxSize: box, contentBoxSize: box }], this)
    }
    target.layoutListeners.add(report)
    this.stops.set(target, () => { target.layoutListeners.delete(report) })
    target.update?.()
    if (target.layout.width !== 0 || target.layout.height !== 0) queueMicrotask(() => { if (this.stops.has(target)) report(target.layout.width, target.layout.height) })
  }
  unobserve(target: DomElement): void { this.stops.get(target)?.(); this.stops.delete(target) }
  disconnect(): void { for (const stop of this.stops.values()) stop(); this.stops.clear() }
}

/**
 * Tell what observes the boxes around an element their sizes in the layout just committed, before that layout is drawn.
 * The native events that carry them otherwise arrive a frame after it.
 * @param from - the innermost box whose size may have changed.
 */
export function reportLayout(from: DomElement): void {
  for (let box: DomElement | null = from; box !== null && box.scrollPart === undefined; box = box.parentElement) {
    if (box.layoutListeners.size === 0) continue
    const rect = box.native?.getBoundingClientRect?.()
    if (rect === undefined || (Math.abs(rect.width - box.layout.width) < 0.5 && Math.abs(rect.height - box.layout.height) < 0.5)) continue
    box.layout = { width: rect.width, height: rect.height }
    for (const listener of [...box.layoutListeners]) listener(rect.width, rect.height)
  }
}

const visibilityChecks = new Set<() => void>()
/** Watched children of one element from which the ones near the watched heights are found by halving. */
const HALVED_FROM = 12
let visibilityQueued = false
/** Re-evaluate visibility observers after a scroll or layout, once per frame. */
export function checkVisibility(): void {
  if (visibilityQueued || visibilityChecks.size === 0) return
  visibilityQueued = true
  requestAnimationFrame(() => { visibilityQueued = false; for (const check of [...visibilityChecks]) check() })
}

class VisibilityObserver {
  private readonly seen = new Map<DomElement, boolean | undefined>()
  /** The targets not known to be outside: the ones inside, and the ones not looked at yet. */
  private readonly open = new Set<DomElement>()
  private readonly check = (): void => {
    const scroller = this.options?.root as DomElement | null | undefined
    const root = scroller?.getBoundingClientRect() ?? new DomRect(0, 0, getEnv().width, getEnv().height)
    const ahead = scroller?.ahead ?? 0
    const margin = (this.options?.rootMargin ?? '0px').split(/\s+/u).map(part => part.endsWith('%') ? Number.parseFloat(part) * root.height / 100 : Number.parseFloat(part))
    const top = margin[0] ?? 0
    const right = margin[1] ?? top
    const bottom = margin[2] ?? top
    const left = margin[3] ?? right
    const changes: { readonly boundingClientRect: DomRect }[] = []
    // One that was outside and stands among siblings that are outside still is: only the others are measured.
    const near = new Set(this.open)
    this.reach(root.top - top, root.bottom + bottom, near)
    for (const target of near) {
      const before = this.seen.get(target)
      const seat = target.getBoundingClientRect()
      const rect = ahead === 0 ? seat : new DomRect(seat.x, seat.y - ahead, seat.width, seat.height)
      const height = Math.min(rect.bottom, root.bottom + bottom) - Math.max(rect.top, root.top - top)
      const inside = height >= 0 && rect.right >= root.left - left && rect.left <= root.right + right && target.isConnected
      if (inside) this.open.add(target)
      else this.open.delete(target)
      if (inside === before) continue
      this.seen.set(target, inside)
      changes.push({ target, isIntersecting: inside, intersectionRatio: inside ? rect.height === 0 ? 1 : Math.min(1, height / rect.height) : 0, boundingClientRect: rect, rootBounds: root, intersectionRect: rect } as { readonly boundingClientRect: DomRect })
    }
    if (changes.length > 0) this.callback(changes.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top), this)
  }
  /**
   * Watched children of one element, in its order, and the targets that stand alone. Kept between frames: a conversation
   * watches each of its rows, and going through them all on every frame of a scroll cost more the longer it was.
   */
  private groups: { readonly lists: readonly { readonly list: DomElement; readonly children: DomList; readonly count: number; readonly first: DomElement | undefined; readonly last: DomElement | undefined; readonly rows: readonly DomElement[] }[]; readonly loose: readonly DomElement[] } | undefined
  private grouped(): NonNullable<VisibilityObserver['groups']> {
    const kept = this.groups
    if (kept?.lists.every(({ list, children, count, first, last }) => { const now = list.children; return now === children && now.length === count && now[0] === first && now[now.length - 1] === last }) === true) return kept
    const counts = new Map<DomElement, number>()
    for (const target of this.seen.keys()) if (target.parentElement !== null) counts.set(target.parentElement, (counts.get(target.parentElement) ?? 0) + 1)
    const lists: { list: DomElement; children: DomList; count: number; first: DomElement | undefined; last: DomElement | undefined; rows: DomElement[] }[] = []
    const halved = new Set<DomElement>()
    for (const [list, count] of counts) {
      if (count < HALVED_FROM) continue
      // A list across, or one that wraps, is measured whole.
      const flow = list.computedCss?.()
      if (flow === undefined || (flow['flex-direction'] ?? 'column').startsWith('row') || flow['display'] === 'grid') continue
      const children = list.children
      lists.push({ list, children, count: children.length, first: children[0], last: children[children.length - 1], rows: children.filter(child => this.seen.has(child)) })
      halved.add(list)
    }
    const loose = [...this.seen.keys()].filter(target => target.parentElement === null || !halved.has(target.parentElement))
    return this.groups = { lists, loose }
  }
  /**
   * Add the targets that can be between two heights, found without measuring the others: targets that are children of
   * one element stand in its order, so halving finds the ones around those heights, and the others are above or below.
   */
  private reach(from: number, to: number, near: Set<DomElement>): void {
    const { lists, loose } = this.grouped()
    for (const target of loose) near.add(target)
    for (const { rows } of lists) {
      // A row without a box, as a hidden one, says nothing of where it stands: the one before it does.
      const boxOf = (at: number, low: number): { at: number; box: DomRect | undefined } => {
        for (let close = at; close >= low; close--) { const box = (rows[close] as DomElement).getBoundingClientRect(); if (box.height > 0) return { at: close, box } }
        return { at, box: undefined }
      }
      let low = 0
      let high = rows.length
      while (low < high) {
        const middle = (low + high) >>> 1
        const { at, box } = boxOf(middle, low)
        if (box === undefined || box.bottom < from) low = middle + 1
        else high = at
      }
      let end = low
      while (end < rows.length) { const box = (rows[end] as DomElement).getBoundingClientRect(); if (box.height > 0 && box.top > to) break; end++ }
      for (let at = Math.max(0, low - 1); at <= Math.min(end, rows.length - 1); at++) near.add(rows[at] as DomElement)
    }
  }
  constructor(private readonly callback: (entries: unknown[], observer: VisibilityObserver) => void, private readonly options?: { root?: unknown; rootMargin?: string; threshold?: unknown }) {}
  observe(target: DomElement): void { this.seen.set(target, undefined); this.open.add(target); this.groups = undefined; visibilityChecks.add(this.check); checkVisibility() }
  unobserve(target: DomElement): void { this.seen.delete(target); this.open.delete(target); this.groups = undefined; if (this.seen.size === 0) visibilityChecks.delete(this.check) }
  disconnect(): void { this.seen.clear(); this.open.clear(); this.groups = undefined; visibilityChecks.delete(this.check) }
  takeRecords(): never[] { return [] }
}

interface MutationOptions { readonly childList?: boolean; readonly attributes?: boolean; readonly subtree?: boolean; readonly attributeFilter?: readonly string[] }
interface MutationRecord { readonly type: 'childList' | 'attributes'; readonly target: DomElement; readonly attributeName: string | null; readonly addedNodes: DomElement[]; readonly removedNodes: DomElement[] }
class TreeObserver {
  readonly watched = new Map<DomElement, MutationOptions>()
  private records: MutationRecord[] = []
  constructor(private readonly callback: (records: MutationRecord[], observer: TreeObserver) => void) {}
  observe(target: DomElement, options: MutationOptions): void { this.watched.set(target, options); treeObservers.add(this); attributeObservers = countAttributeObservers() }
  disconnect(): void { this.watched.clear(); this.records = []; treeObservers.delete(this); attributeObservers = countAttributeObservers() }
  takeRecords(): MutationRecord[] { return this.records.splice(0) }
  private wants(record: MutationRecord): boolean {
    for (const [target, options] of this.watched) {
      if (record.type === 'childList' ? options.childList !== true : options.attributes !== true && options.attributeFilter === undefined) continue
      if (record.type === 'attributes' && options.attributeFilter?.includes(record.attributeName ?? '') === false) continue
      if (target === record.target || (options.subtree === true && (target === document.body || target.contains(record.target)))) return true
    }
    return false
  }
  /** Keep a change for the callback, which hears of all of them at the end of the task. */
  note(record: MutationRecord): void {
    if (!this.wants(record)) return
    if (this.records.length === 0) queueMicrotask(() => { const records = this.takeRecords(); if (records.length > 0) this.callback(records, this) })
    this.records.push(record)
  }
}
const treeObservers = new Set<TreeObserver>()
let attributeObservers = 0
const countAttributeObservers = (): number => [...treeObservers].filter(observer => [...observer.watched.values()].some(options => options.attributes === true || options.attributeFilter !== undefined)).length
const NONE: DomElement[] = []
function noteChild(target: DomElement, child: DomElement, added: boolean): void {
  for (const observer of treeObservers) observer.note({ type: 'childList', target, attributeName: null, addedNodes: added ? [child] : NONE, removedNodes: added ? NONE : [child] })
}
function noteAttribute(target: DomElement, attributeName: string): void {
  if (attributeObservers > 0) for (const observer of treeObservers) observer.note({ type: 'attributes', target, attributeName, addedNodes: NONE, removedNodes: NONE })
}
/**
 * Tell mutation observers which attributes a render changed.
 * @param element - the rendered element.
 * @param before - its props in the render before.
 * @param after - its props now.
 */
export function noteProps(element: DomElement, before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): void {
  if (attributeObservers === 0 || before === after) return
  const compare = (name: string): void => {
    if (before[name] !== after[name] && name !== 'children' && typeof (after[name] ?? before[name]) !== 'function' && typeof (after[name] ?? before[name]) !== 'object') noteAttribute(element, name === 'className' ? 'class' : name)
  }
  // Runs for every render while anything watches attributes: nothing is put together for it.
  for (const name in after) compare(name)
  for (const name in before) if (!(name in after)) compare(name)
}

function mediaList(query: string): object {
  const target = new DomTarget()
  let last = matchesMedia(query)
  let stop: (() => void) | undefined
  const follow = (): void => {
    stop ??= subscribeStyles(() => {
      const next = matchesMedia(query)
      if (next === last) return
      last = next
      target.dispatchEvent(new DomEvent('change', { matches: next, media: query }))
    })
  }
  const leave = (type: string, listener: Listener): void => { target.removeEventListener(type, listener); if (!target.hasListener('change')) { stop?.(); stop = undefined } }
  return {
    media: query,
    get matches() { return matchesMedia(query) },
    addEventListener: (type: string, listener: Listener) => { follow(); target.addEventListener(type, listener) },
    removeEventListener: leave,
    addListener: (listener: Listener) => { follow(); target.addEventListener('change', listener) },
    removeListener: (listener: Listener) => { leave('change', listener) },
  }
}

/** A window opened without an address, as a page must within a click. Here nothing opens until it gets one. */
interface PendingWindow { opener: null; readonly closed: boolean; readonly location: { href: string; assign(url: string): void; replace(url: string): void }; close(): void }
function pendingWindow(): PendingWindow {
  let closed = false
  const go = (url: string): void => { if (!closed) window.openLink?.(url) }
  return {
    opener: null,
    get closed() { return closed },
    location: { get href() { return 'about:blank' }, set href(url) { go(url) }, assign: go, replace: go },
    close: () => { closed = true },
  }
}

/** Values the window answers beyond the JavaScript globals; the rest falls through to them. */
export interface DomWindow extends DomTarget {
  readonly location: DomLocation
  readonly history: DomHistory
  readonly localStorage: DomStorage
  readonly sessionStorage: DomStorage
  open(url?: string | URL, target?: string): PendingWindow | null
  /** Set by the app: starts the client again from its sign-in check, as a browser loads the page again. */
  reload?: () => void
  /** Set by the app: whether the page has left its session, so that a new address is a new load and no route change. */
  left?: () => boolean
  /** Set by the app: opens a link outside the conversation. */
  openLink?: (url: string) => void
  /** Set by the app: hands a file to the phone. */
  saveFile?: (url: string, name: string) => void
  /** Set by the app: what a file field opens. */
  pickFiles?: (accept: string, multiple: boolean) => Promise<readonly unknown[]>
  readonly navigator: Record<string, unknown>
  [field: string]: unknown
}

export const document = new DomDocument()

/** The base a custom element extends; `instanceof` accepts every element for the base itself. */
class HtmlElement extends DomElement {
  static override [Symbol.hasInstance](value: unknown): boolean { return this === HtmlElement ? value instanceof DomElement : Function.prototype[Symbol.hasInstance].call(this, value) }
}

function elementClass(...tags: string[]): unknown {
  return class { static [Symbol.hasInstance](value: unknown): boolean { return value instanceof DomElement && (tags.length === 0 || tags.includes(value.localName)) } }
}
const eventClass = (defaults: Record<string, unknown> = {}): unknown => class extends DomEvent { constructor(type: string, init?: Record<string, unknown>) { super(type, { ...defaults, ...init }) } }

const target = new DomTarget()
const own: Record<string, unknown> = {
  addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target), emit: target.emit.bind(target), hasListener: target.hasListener.bind(target),
  document, location: new DomLocation(), localStorage: new DomStorage(), sessionStorage: new DomStorage(),
  matchMedia: mediaList, scrollTo: () => {}, scrollX: 0, scrollY: 0, close: () => {}, focus: () => {}, name: '', opener: null,
  getSelection: () => ({ isCollapsed: true, rangeCount: 0, anchorNode: null, focusNode: null, toString: () => '', removeAllRanges: () => {}, addRange: () => {}, getRangeAt: () => undefined }),
  getComputedStyle: (element: DomElement) => computedStyle(element),
  open: (url: string | URL = '') => { if (url === '' || url === 'about:blank') return pendingWindow(); window.openLink?.(String(url)); return null },
  ResizeObserver: LayoutObserver, IntersectionObserver: VisibilityObserver, MutationObserver: TreeObserver, DOMRect: DomRect, DOMRectReadOnly: DomRect,
  Element: elementClass(), HTMLElement: HtmlElement, customElements, Node: Object.assign(elementClass() as object, { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_CONTAINED_BY: 16, DOCUMENT_POSITION_CONTAINS: 8, ELEMENT_NODE: 1, TEXT_NODE: 3 }),
  HTMLInputElement: elementClass('input'), HTMLTextAreaElement: elementClass('textarea'), HTMLButtonElement: elementClass('button'), HTMLSelectElement: elementClass('select'),
  HTMLMetaElement: elementClass('meta'), HTMLImageElement: elementClass('img'), HTMLIFrameElement: elementClass('iframe'), HTMLFrameElement: elementClass('frame'), HTMLAnchorElement: elementClass('a'),
  HTMLMediaElement: Object.assign(elementClass('video', 'audio') as object, { HAVE_NOTHING: 0, HAVE_METADATA: 1, HAVE_CURRENT_DATA: 2, HAVE_FUTURE_DATA: 3, HAVE_ENOUGH_DATA: 4 }),
  HTMLVideoElement: elementClass('video'), HTMLAudioElement: elementClass('audio'), HTMLCanvasElement: elementClass('canvas'), SVGElement: elementClass('svg', 'path', 'g'), HTMLFormElement: elementClass('form'), HTMLDialogElement: elementClass('dialog'),
  Event: eventClass(), CustomEvent: eventClass(), KeyboardEvent: eventClass(), MouseEvent: eventClass(), PointerEvent: eventClass({ pointerType: 'touch' }), InputEvent: eventClass(), PopStateEvent: eventClass(), WheelEvent: eventClass(), FocusEvent: eventClass(), DragEvent: eventClass(), ClipboardEvent: eventClass(), TouchEvent: eventClass(),
  navigator: { language: 'en', languages: ['en'], userAgent: 'AevenNative', maxTouchPoints: 5, onLine: true, platform: '', vendor: '' },
  screen: { get width() { return getEnv().width }, get height() { return getEnv().height } },
}
Object.defineProperties(own, {
  innerWidth: { enumerable: true, get: () => getEnv().width }, innerHeight: { enumerable: true, get: () => getEnv().height },
  visualViewport: { enumerable: true, get: () => undefined },
})

let quietAt = 0
/** Work that can wait stays out of the way for this many milliseconds: a finger is down or something moves. */
export function busyFor(ms: number): void { quietAt = Math.max(quietAt, performance.now() + ms) }

const LONGEST_IDLE_WAIT_MS = 5000
/** What a piece of idle work may take: half a frame, so a touch that comes in is answered in the next one. */
const IDLE_MS = 8
let idleIds = 0
const idles = new Map<number, ReturnType<typeof setTimeout> | undefined>()
own['requestIdleCallback'] = (run: (deadline: object) => void): number => {
  const id = ++idleIds
  const since = performance.now()
  const wait = (): void => {
    const left = quietAt - performance.now()
    if (left > 0 && performance.now() - since < LONGEST_IDLE_WAIT_MS) { idles.set(id, setTimeout(wait, left + 16)); return }
    idles.delete(id)
    const until = performance.now() + IDLE_MS
    run({ didTimeout: false, timeRemaining: () => Math.max(0, until - performance.now()) })
  }
  // What asked is on screen first, and what waited for that (a loader that fades) has started.
  requestAnimationFrame(() => { requestAnimationFrame(() => { if (idles.has(id)) idles.set(id, setTimeout(wait, 16)) }) })
  idles.set(id, undefined)
  return id
}
own['cancelIdleCallback'] = (id: number): void => { clearTimeout(idles.get(id)); idles.delete(id) }

/** The window: the document-side values above, falling through to the JavaScript globals. */
export const window = new Proxy(own, {
  get: (values, name) => {
    if (name === 'window' || name === 'self' || name === 'globalThis' || name === 'top' || name === 'parent') return window
    if (name in values) return values[name as string]
    const value = (globalThis as Record<PropertyKey, unknown>)[name]
    return typeof value === 'function' && /^(?:setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|cancelAnimationFrame|queueMicrotask|fetch)$/u.test(String(name)) ? value.bind(globalThis) : value
  },
  has: (values, name) => name in values || name in globalThis,
  set: (values, name, value) => { values[name as string] = value; return true },
}) as unknown as DomWindow
own['history'] = new DomHistory()

// The client asks how its page was carried, to know how many pictures may load side by side. The app has no page load to
// report; its requests to Æven Cloud share one HTTP/2 connection, as a page from there does.
const entriesByType = performance.getEntriesByType.bind(performance)
performance.getEntriesByType = ((type: Parameters<typeof entriesByType>[0] | 'navigation') => (
  type === 'navigation' ? [{ nextHopProtocol: (own['location'] as DomLocation).protocol === 'https:' ? 'h2' : 'http/1.1' }] : entriesByType(type)
)) as typeof performance.getEntriesByType

/** What a browser reports for properties no rule states, where the client reads them. */
const INITIAL: Record<string, string> = { 'overflow-x': 'visible', 'overflow-y': 'visible', 'position': 'static' }
function computedStyle(element: DomElement): object {
  const css = element.computedCss?.() ?? {}
  return new Proxy({}, {
    get: (_target, name) => {
      if (name === 'getPropertyValue') return (property: string) => element.computedValue?.(property) ?? css[property] ?? ''
      return typeof name === 'string' ? css[kebab(name)] ?? INITIAL[kebab(name)] ?? '' : undefined
    },
  })
}
export interface DomElement { catchUp: () => void; computedCss?: () => Record<string, string>; computedValue?: (property: string) => string | undefined }

/** Mounted elements whose class carries a name, for the development aid. */
export function countMounted(name: string): number { let count = 0; for (const element of mounted) if (element.className.includes(name)) count++; return count }

/** Track a mounted element for identifier lookups. */
export function trackMounted(element: DomElement): () => void {
  mounted.add(element)
  return () => { mounted.delete(element) }
}

export { registerSheet, relevantAttributes }

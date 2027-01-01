/**
 * Renders the web client's elements as native views: `div` becomes a View, text a Text, `overflow: auto` a ScrollView,
 * `input` a TextInput and `svg` a native vector, each styled by the cascade in `computed.ts`.
 */

import {
  cloneElement, Component, createContext, createRef, Fragment, isValidElement, use, useCallback, useEffect, useImperativeHandle, useInsertionEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore,
  createElement as h, type ComponentRef, type ComponentType, type Context, type ReactElement, type ReactNode, type Ref, type RefObject,
} from 'react'
import { Image as Drawing } from 'expo-image'
import { findNodeHandle, Image, LayoutAnimation, Platform, processColor, ScrollView, Text, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native'
import Animated, { cubicBezier, linear, steps } from 'react-native-reanimated'
import { BlurView } from 'expo-blur'
import { Canvas } from './canvas'
import { compute, depth, easing, firstBaseline, handedApart, inFlow, sag, sameStyle, transitionRows, type Computed } from './computed'
import { slideLeft } from '../native/sidebar-slide'
import { addressOf, busyFor, checkVisibility, dispatch, document, DomElement, DomEvent, LayoutObserver, noteArrived, noteProps, trackMounted, window, type NativeHandle, shifted } from './document'
import { BackdropSource, BackdropView, canMove, foldView, HazeView, keepRows, maskView, moveView, onFolded, rideView, slideView, stickView, type Mask } from '../../modules/motion'
import { expectPortal, landPortal } from './effects'
import { fadeOf, FadingRun } from './fade'
import { Check, Range, Select, type Option } from './fields'
import { markup } from './html'
import { Sound, Video } from './media'
import { Frame } from './frame'
import { getEnv, matchVersion, setRem, styleVersion, subscribeStyles } from './env'
import { LIKELY, useFar, useRow } from './rows'
import { earlier, EMPTY, FOCUS, FOCUS_WITHIN, MatchNode, Reach, relevantAttributes, StyleNode, type Position } from './sheet'
import { SVG_TAGS, SvgElement } from './svg'
import { inlineOf } from './inline'
import { tags } from './tags'
import { inkOf, split } from './values'
import { milliseconds, poseOf, withoutPose } from './motion'

easing.cubic = cubicBezier
easing.steps = count => steps(count)
easing.points = points => linear(...points)

type Props = Record<string, unknown> & { children?: ReactNode; ref?: Ref<unknown> }

/** What an element inherits from the one around it. */
export interface Surroundings {
  /** Its `node` is the style parent; a restyle replaces that without a render, so read it when rendering. */
  readonly element: DomElement
  /** Whether the element sits inside a `Text`, where only text and inline boxes may render. */
  readonly inText: boolean
}

const AnimatedText = Animated.Text
const AnimatedView = Animated.View

let bodyVersion = -1
let page: { readonly key: string; readonly html: MatchNode; readonly body: MatchNode } | undefined
let pageInline: { readonly key: string; readonly html: StyleNode; readonly body: StyleNode } | undefined
/** Bring the document's own style nodes up to the current theme attributes; everything inherits from them. */
export function stylePage(): void {
  if (bodyVersion === styleVersion() && document.body.node !== undefined) return
  bodyVersion = styleVersion()
  const html = document.documentElement
  const { body } = document
  // Text sizes are the web's rem sizes; the root size arrives as the theme writes it to the document.
  const size = Number.parseFloat(html.inlineStyle['font-size'] ?? '')
  if (Number.isFinite(size)) setRem(size)
  const key = JSON.stringify([html.className, html.attributes, body.className, body.attributes])
  if (page?.key !== key) {
    const htmlMatch = new MatchNode(undefined, 'html', html.className, { ...html.attributes }, 0, undefined)
    page = { key, html: htmlMatch, body: new MatchNode(htmlMatch, 'body', body.className, { ...body.attributes }, 0, undefined) }
    pageInline = undefined
  }
  const inlineKey = JSON.stringify([html.inlineStyle, body.inlineStyle])
  if (pageInline?.key !== inlineKey) {
    const htmlNode = new StyleNode(undefined, page.html, { ...html.inlineStyle })
    pageInline = { key: inlineKey, html: htmlNode, body: new StyleNode(htmlNode, page.body, { ...body.inlineStyle }) }
  }
  html.node = pageInline.html
  body.node = pageInline.body
}

/** Surroundings of what the application and its popups draw in. */
export function bodySurroundings(): Surroundings {
  stylePage()
  return surroundings(document.body, false)
}

/** What a node draws: its own style and its pseudo-elements'. */
function drawing(node: StyleNode): readonly unknown[] {
  return [compute(node), ...['before', 'after', 'placeholder'].map((name) => { const pseudo = node.pseudo(name); return pseudo === undefined ? undefined : compute(pseudo) })]
}

/** Whether an element draws the same in both of two lists of its and its pseudo-elements' styles. */
function drawsSame(element: DomElement, next: readonly unknown[]): boolean {
  const { drawn } = element
  return next.every((style, at) => style === drawn[at] || (style !== undefined && drawn[at] !== undefined && sameStyle(style as Computed, drawn[at] as Computed)))
    && ((element.localName !== 'svg' && element.localName !== 'iframe') || !element.readsVars || (next[0] as Computed).vars === (drawn[0] as Computed | undefined)?.vars)
}

/** How many elements a restyle has had render. */
let redrawn = 0

/** Give an element the style its place and parent now call for; it renders again only when it draws something else. */
function restyle(element: DomElement, around?: Reach): boolean {
  const parent = element.parentElement?.node
  const { held } = element
  if (parent === undefined || element.nodeUnder === undefined || held === undefined) return false
  const node = element.nodeUnder(parent)
  // The style an element last drew tells whether a new window or theme state reached it.
  const before = element.drawn[0] as Computed | undefined
  element.node = node
  if (node === held && before?.version === styleVersion()) return false
  const next = drawing(node)
  const same = drawsSame(element, next)
  element.drawn = next
  const now = next[0] as Computed
  if (!same) {
    redrawn++
    element.update?.()
    // The parent's arrangement depends on which of its children are blocks.
    if (now.display !== before?.display) element.parentElement?.update?.()
  }
  element.passed = node
  const reach = reachOf(held, before, node, now)
  if (reach !== null) passOn(element, reach, around)
  return true
}

/** @returns what a change of an element can reach inside it: nothing (null), or perhaps everything (undefined). */
function reachOf(held: StyleNode, before: Computed | undefined, node: StyleNode, now: Computed): Reach | null | undefined {
  // Nothing inside can tell the difference when neither the selectors nor the inherited values changed.
  if (now === before && node.match.lineage() === held.match.lineage()) return null
  const vars = before === undefined ? undefined : handedApart(before, now)
  const reach = vars === undefined ? undefined : Reach.of(held.match.toldApart(node.match), vars)
  return reach?.everything === true ? undefined : reach
}

/**
 * Bring a change of an element to the elements inside it. What cannot reach them leaves them as they are.
 * @param around - a change further out that the elements inside are being told of already.
 */
function passOn(element: DomElement, reach: Reach | undefined, around?: Reach | null): void {
  if (reach === undefined) { restyleInside(element); return }
  element.leaveBehind()
  if (around !== undefined && around !== null && reach.within(around)) return
  restyleMet(metIn(element, reach, false, repaints), reach)
}

/**
 * The elements inside one that a change can reach.
 * @param inside - whether the change reaches every element in this one.
 * @param later - whether rows out of sight are left for {@link restyleLater}.
 */
function metIn(element: DomElement, reach: Reach, inside: boolean, later: boolean): DomElement[] {
  const met: DomElement[] = []
  // A rule that styles elements it does not name, as `.actions > * > *` does, reaches what stands in the element it names.
  const visit = (parent: DomElement, within: boolean): void => {
    const list = parent.childElements.ordered()
    for (let at = 0; at < list.length; at++) {
      const child = list[at] as DomElement
      if (later && canWait(child)) { restyleLater(child, reach, within); continue }
      if (child.held !== undefined && (within || reach.meets(child.held, child.readsVars && (child.localName === 'svg' || child.localName === 'iframe')))) met.push(child)
      if (child.childElements.size > 0) visit(child, within || (child.held !== undefined && reach.holds(child.held)))
    }
  }
  visit(element, inside)
  return met
}

function restyleMet(met: readonly DomElement[], reach: Reach): void {
  const moved = new Set<DomElement>()
  for (const child of met) if (restyle(child, reach) && child.parentElement !== null) moved.add(child.parentElement)
  for (const parent of moved) for (const child of parent.childElements) followPlace(child)
}

/**
 * Whether the pass under way changes what the page looks like and no size in it, as another theme does. Its rows out of
 * sight can follow in the frames after it: what reads their style meanwhile, as a render does, is given the new one.
 */
let repaints = false
let sizesPassed = ''
/** Bring the page up to the window, the theme and the sheets as they are now. */
export function restylePage(): void {
  const { dark: _dark, insets: { top, right, bottom, left }, ...window } = getEnv()
  const sizes = JSON.stringify([window, top, right, bottom, left, matchVersion(), ...[document.documentElement, document.body].map(({ inlineStyle }) => Object.entries(inlineStyle).filter(([name]) => name.includes('font-size')))])
  repaints = sizes === sizesPassed
  sizesPassed = sizes
  try { restyleInside(document.body) } finally { repaints = false }
}

/** How far a box is from the window, in points, and whether that is further than a short scroll brings into it. */
function awayFrom({ top, bottom, left, right }: DOMRectReadOnly): number { const { width, height } = getEnv(); return Math.max(0, top - height, -bottom, left - width, -right) }
/** A panel that stands beside the window, as a closed sidebar does. What is in it may lie inside the window and be cut off. */
function isBeside(panel: DomElement): boolean { const { left, right } = panel.getBoundingClientRect(); return right <= 0 || left >= getEnv().width }
/** Whether the element that has its turn is such a panel: each row in it has a turn of its own. */
let beside = false
/** Whether an element can follow a change of the whole page later: nobody sees it. */
function canWait(element: DomElement): boolean { return element.isRow ? beside || outOfSight(element) : element.isAside && isBeside(element) }
function outOfSight(row: DomElement): boolean { return row.far || awayFrom(row.getBoundingClientRect()) > getEnv().height / 4 }

/**
 * Rows and closed panels that still have to follow changes of the whole page, each with the changes and whether they reach all that is in
 * it. Undefined stands for a change that may reach everything; such a row has the style it had until its turn comes.
 */
const late = new Map<DomElement, Map<Reach | undefined, boolean>>()
/** Elements brought up to such a change in one frame: what a phone renders in about that time. */
const LATE_AT_ONCE = 16
let following = false
function restyleLater(row: DomElement, reach: Reach | undefined, inside: boolean): void {
  if (!following) { following = true; requestAnimationFrame(followLate) }
  let changes = late.get(row)
  if (changes === undefined) late.set(row, changes = new Map())
  changes.set(reach, inside || changes.get(reach) === true)
}
/** The reader may have scrolled meanwhile: the row nearest the window is next. */
function nextLate(): DomElement | undefined {
  let nearest: DomElement | undefined
  let least = Infinity
  for (const row of late.keys()) {
    if (!row.isConnected) { late.delete(row); continue }
    const away = awayFrom(row.getBoundingClientRect())
    if (away < least) { least = away; nearest = row }
  }
  return nearest
}
function followLate(): void {
  const until = redrawn + LATE_AT_ONCE
  // Rows inside a row, as the blocks of a long answer are, have a turn of their own.
  repaints = true
  try {
    for (let row = nextLate(); row !== undefined && redrawn < until; row = nextLate()) {
      const changes = late.get(row)
      late.delete(row)
      beside = row.isAside && isBeside(row)
      if (changes?.has(undefined) === true) { if (!restyle(row)) catchUpInside(row); continue }
      for (const [reach, inside] of changes ?? []) {
        if (reach === undefined) continue
        const held = row.held
        const met = metIn(row, reach, inside || (held !== undefined && reach.holds(held)), true)
        restyleMet(held !== undefined && (inside || reach.meets(held, false)) ? [row, ...met] : met, reach)
      }
    }
  } finally { repaints = false; beside = false }
  following = late.size > 0
  if (following) requestAnimationFrame(followLate)
}
/** A row that took a change over by itself meanwhile has left what is in it behind: reading their nodes brings them up. */
function catchUpInside(element: DomElement): void {
  for (const child of element.childElements) {
    if (canWait(child)) { restyleLater(child, undefined, true); continue }
    void child.node
    catchUpInside(child)
  }
}

/** Take over the changes around an element that passed it by. */
DomElement.prototype.catchUp = function catchUp(this: DomElement): void {
  const parent = this.parentElement?.held
  this.behind = false
  if (parent === undefined || this.nodeUnder === undefined) return
  const node = this.nodeUnder(parent)
  if (node === this.held) return
  const next = drawing(node)
  if (!drawsSame(this, next)) { redrawn++; this.update?.() }
  this.held = node
  this.passed = node
  this.drawn = next
  for (const child of this.childElements) child.behind = true
}

/** Restyle everything inside an element whose style node changed, visiting elements directly instead of rendering. */
export function restyleInside(element: DomElement): void {
  let changed = false
  for (const child of element.childElements) {
    if (repaints && canWait(child)) restyleLater(child, undefined, true)
    else if (restyle(child)) changed = true
  }
  if (changed) for (const child of element.childElements) followPlace(child)
}

/**
 * Turn a state on for an element and everything around it, off for the elements that had it before.
 * @param flag - the selector state bit.
 * @param element - innermost element in the state, or null for none.
 */
export function mark(flag: number, element: DomElement | null): void {
  const before = marked.get(flag) ?? []
  const now: DomElement[] = []
  for (let node = element; node !== null && node !== document.body; node = node.parentElement) now.unshift(node)
  marked.set(flag, now)
  for (const node of before) if (!now.includes(node)) { node.flags &= ~flag; restyle(node) }
  for (const node of now) if ((node.flags & flag) === 0) { node.flags |= flag; restyle(node) }
}
const marked = new Map<number, readonly DomElement[]>()

/** Restyle an element if it stands elsewhere among its siblings than it did. */
function followPlace(element: DomElement | null): void { if (element?.takePlace?.() === true) element.replaced?.() }

/** Where an element stands among its siblings, in the values its rules and margins read. */
function placeOf(element: DomElement, exact: boolean): Position | undefined {
  const near = element.parentElement?.childElements
  const at = near?.indexOf(element) ?? -1
  return near === undefined || at < 0 ? undefined : placeIn(near.ordered(), at, exact, element.held?.behind() ?? 0)
}
function placeIn(list: ArrayLike<DomElement>, at: number, exact: boolean, wanted: number): Position {
  let above: number | undefined
  for (let index = at - 1; index >= 0; index--) {
    const node = list[index]?.held
    if (node === undefined) continue
    const style = compute(node)
    if (!inFlow(style)) continue
    above = typeof style.box.marginBottom === 'number' ? style.box.marginBottom : 0
    break
  }
  return { index: exact ? at : Math.min(at, 1), last: at === list.length - 1, previous: list[at - 1]?.held?.match, behind: wanted === 0 ? 0 : earlier(wanted, at, index => list[index]?.held?.match), above }
}

DomElement.prototype.computedCss = function computedCss(this: DomElement) { return this.node === undefined ? {} : compute(this.node).css }
DomElement.prototype.computedValue = function computedValue(this: DomElement, property) {
  if (this.node === undefined) return undefined
  const style = compute(this.node)
  return property.startsWith('--') ? style.vars[property] : style.css[property]
}

export const SurroundingsContext = createContext<Surroundings | null>(null)

/** Children without the wrappers React allows around them. */
function flatten(children: ReactNode, out: ReactNode[] = []): ReactNode[] {
  if (Array.isArray(children)) { for (const child of children) flatten(child as ReactNode, out) } else if (isValidElement<{ children?: ReactNode }>(children) && (children.type === Fragment || children.type === TextFragment)) flatten(children.props.children, out)
  else if (children !== null && children !== undefined && typeof children !== 'boolean' && children !== '') out.push(children)
  return out
}

/**
 * What a line of text that begins with a box needs before it on iOS: a character of no width. iOS takes a paragraph's
 * line height from its first character, and a box has none, so such a line came out lower and its letters too high.
 * @param node - the element whose line it is.
 * @param run - the line's content.
 * @returns the character, or null where none is needed.
 */
function lead(node: StyleNode, run: readonly ReactNode[]): string | null {
  if (Platform.OS !== 'ios' || run.length === 0 || isText(run[0])) return null
  const first = childDisplay(node, run[0])
  return first === undefined || ((first.display === 'inline' || first.display === 'inline-block') && !hasBox(first)) ? null : '\u200B'
}

/**
 * A fragment that holds text of its own. An element reads its children through it; where a component returned it, the
 * text needs a native text view unless it already lies in one.
 */
export function TextFragment({ children }: { children?: ReactNode }): ReactNode {
  const around = use(SurroundingsContext)
  if (around === null || around.inText || around.element.node === undefined) return children
  const style = compute(around.element.node)
  const items = flatten(children)
  if (arrange(around.element.node, style, items).length !== items.length) return unspaced(children)
  const runs: ReactNode[][] = []
  let open = false
  for (const child of items) {
    const inline = isText(child) || childDisplay(around.element.node, child)?.inline === true
    if (inline && open && !style.flex) runs.at(-1)?.push(child)
    else runs.push([child])
    open = inline
  }
  return runs.map((run, index) => !run.some(isText) ? <Fragment key={`run-${index}`}>{run}</Fragment> : run.every(isBlank) ? null
    : <SurroundingsContext key={`run-${index}`} value={surroundings(around.element, true)}><Text style={style.text as never} {...style.lines === undefined ? {} : { numberOfLines: style.lines }}>{lead(around.element.node as StyleNode, run)}{keyed(run.map(child => typeof child === 'string' ? collapse(child, style.css) : child))}</Text></SurroundingsContext>)
}

const BLOCK_TAGS = new Set(['p', 'div', 'ul', 'ol', 'li', 'dl', 'pre', 'blockquote', 'table', 'hr', 'section', 'figure', 'details', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
/**
 * A fragment's props without the line breaks beside its blocks, which draw nothing. With one, the fragment would be of
 * another type, and all it holds would mount again as a block is finished.
 */
export function unbroken<P extends { children?: unknown }>(type: unknown, props: P): P {
  const { children } = props
  if (type !== Fragment || !Array.isArray(children) || !children.some(isBreak)
    || !children.some(child => isValidElement(child) && BLOCK_TAGS.has(tags.get(child.type) ?? ''))) return props
  return { ...props, children: children.map((child: unknown) => isBreak(child) ? null : child) }
}
const isBreak = (child: unknown): boolean => typeof child === 'string' && /^\s*\n\s*$/u.test(child)

/** The component for a JSX type: HTML tags are native elements, and a fragment with text in it brings that text along. */
export function nativeType(type: unknown, children: unknown): unknown {
  if (typeof type === 'string') return elementType(type)
  return type === Fragment && (Array.isArray(children) ? children.some(child => typeof child === 'string' || typeof child === 'number') : typeof children === 'string' || typeof children === 'number') ? TextFragment : type
}

const isText = (child: ReactNode): boolean => typeof child === 'string' || typeof child === 'number'

/** Outer display of a child when it is one of our elements; undefined for a component. */
function childDisplay(node: StyleNode, child: ReactNode): Computed | undefined {
  if (!isValidElement<Props>(child)) return undefined
  const tag = tags.get(child.type)
  if (tag === undefined) return undefined
  const props = child.props
  return compute(node.child(tag, typeof props['className'] === 'string' ? props['className'] : '', relevantAttributes(props), 0, undefined, inlineOf(props['style'], {})))
}

const isBlank = (child: ReactNode): boolean => typeof child === 'string' && /^[ \t\r\n]*$/u.test(child)
const isBlock = (style: Computed | undefined): boolean => style !== undefined && !style.inline && style.display !== 'contents'

/** Children that make boxes: whitespace beside a block or between flex items draws nothing. */
function arrange(node: StyleNode, style: Computed, items: ReactNode[]): ReactNode[] {
  if (!items.some(isBlank) || /^(?:pre|pre-wrap|break-spaces)$/u.test(style.css['white-space'] ?? '')) return items
  const solid = items.filter(child => !isBlank(child))
  if (solid.length === 0) return items
  if (style.flex) return solid
  if (solid.some(isText)) return items
  return solid.every(child => childDisplay(node, child)?.inline === true) ? items : solid
}

/**
 * Children without the whitespace {@link arrange} left out, each where it was: React knows them by their place, so a
 * line break that arrives between two blocks leaves both mounted.
 */
function unspaced(children: ReactNode): ReactNode {
  if (isBlank(children)) return null
  if (Array.isArray(children)) return (children as ReactNode[]).map(unspaced)
  if (isValidElement<{ children?: ReactNode }>(children) && (children.type === Fragment || children.type === TextFragment)) return cloneElement(children, { children: unspaced(children.props.children) })
  return children
}

/** Children of a list with a stable key each. */
function keyed(list: readonly ReactNode[]): ReactNode[] {
  return list.map((child, index) => isValidElement(child) ? <Fragment key={child.key ?? `item-${index}`}>{child}</Fragment> : child)
}

/** The content of a block without the line feed at its very end, which closes the last line and opens none, as in CSS. */
function untailed(value: ReactNode): ReactNode {
  if (typeof value === 'string') return value.endsWith('\n') ? value.slice(0, -1) : value
  return Array.isArray(value) && value.length > 0 ? [...(value as ReactNode[]).slice(0, -1), untailed((value as ReactNode[]).at(-1))] : value
}

function collapse(text: string, css: Computed['css']): string {
  const space = css['white-space']
  return space === 'pre' || space === 'pre-wrap' || space === 'break-spaces' ? text : space === 'pre-line' ? text.replaceAll(/[ \t]+/gu, ' ') : text.replaceAll(/[ \t\r\n]+/gu, ' ')
}

/** Whether line feeds in the text break lines. */
function keepsFeeds(css: Computed['css']): boolean {
  const space = css['white-space']
  return space === 'pre' || space === 'pre-wrap' || space === 'break-spaces' || space === 'pre-line'
}

/** A string, `attr()`, or `counter()` in `content`, and the space after it. Every counter the client keeps numbers list items. */
const CONTENT_PART = /(["'])((?:\\.|(?!\1).)*)\1\s*|attr\(([\w-]+)\)\s*|counter\(([\w-]+)\)\s*/gsu
/** An item's number in its list. */
function itemNumber(element: DomElement): number {
  return (element.place?.index ?? element.parentElement?.children.indexOf(element) ?? 0) + Number(element.parentElement?.getAttribute('start') ?? 1)
}

/** Text of a pseudo-element's `content`. */
function contentText(node: StyleNode, element: DomElement): string | undefined {
  const content = compute(node).css['content']
  if (content === undefined || content === 'none' || content === 'normal') return undefined
  return content.replaceAll(CONTENT_PART, (_part, _quote, text: string | undefined, attribute: string | undefined, counter: string | undefined) =>
    text !== undefined ? text.replaceAll(/\\([\da-f]{1,6})\s?/giu, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
      : attribute !== undefined ? element.getAttribute(attribute) ?? '' : counter !== undefined ? String(itemNumber(element)) : '')
}

/** A pseudo-element that is drawn. A rule for every element's gives each one both, nearly always without content. */
function contentful(node: StyleNode | undefined): StyleNode | undefined {
  const content = node === undefined ? undefined : compute(node).css['content']
  return content === undefined || content === 'none' || content === 'normal' ? undefined : node
}

function PseudoElement({ node, element, inText }: { node: StyleNode; element: DomElement; inText: boolean }): ReactNode {
  const style = compute(node)
  const view = useRef<ComponentRef<typeof View>>(null)
  const drives = useMotion(() => tagOf(view.current), style, true)
  const [hidden] = useState(() => drives && startsHidden(style))
  const text = contentText(node, element)
  const top = style.sticky?.top
  const bottom = style.sticky?.bottom
  const sticks = top !== undefined || bottom !== undefined
  // `position: sticky` on a pseudo-element, as the fade over rows that pass under a pinned control: held like a box is.
  useLayoutEffect(() => {
    const tag = tagOf(view.current)
    if (tag === undefined || !sticks) return
    if (element.scrollPart === undefined && !element.solid) { element.solid = true; element.update?.() }
    stickView(tag, { ...top === undefined ? {} : { top }, ...bottom === undefined ? {} : { bottom } })
    return () => { stickView(tag, null) }
  }, [element, sticks, top, bottom])
  if (text === undefined || style.display === 'none') return null
  if (inText && style.box.position !== 'absolute' && text !== '') return <Text style={style.text as never}>{text}</Text>
  if (style.blur > 0 || style.mask !== undefined) return <SeenThrough element={element} style={style} />
  const Box = style.moving ? AnimatedView : View
  return <Box ref={view} collapsable={!drives && !sticks} style={(drives ? withoutPose(style, style.box, hidden) : style.box) as never} pointerEvents="none">{text === '' ? null : <Text style={style.text as never}>{text}</Text>}</Box>
}

/** A pseudo-element that blurs what lies behind it, seen through its mask. */
function SeenThrough({ element, style }: { element: DomElement; style: Computed }): ReactNode {
  const view = useRef<ComponentRef<typeof View>>(null)
  useMask(() => tagOf(view.current), style.mask)
  return <View ref={view} collapsable={false} style={still(style) as never} pointerEvents="none">{style.blur > 0 ? <Backdrop element={element} style={style} /> : null}</View>
}

const tagOf = (view: unknown): number | undefined => (view as { readonly __nativeTag?: number } | null)?.__nativeTag

/**
 * Let the native side set a box's transform, opacity and blur once its CSS animates one of them.
 * @param arrival - called once the box has its view, where that comes after the effects of its first render, as in a popup.
 * @returns whether it does, so React Native must not.
 */
function useMotion(tag: () => number | undefined, style: Computed, able: boolean, arrival?: { current: (() => void) | undefined }): boolean {
  const on = useRef(false)
  if (able && canMove && style.driven !== undefined) on.current = true
  const pose = on.current ? poseOf(style) : undefined
  const drives = on.current && pose !== undefined
  const sent = useRef<{ readonly tag: number; readonly pose: string; readonly plays: string; readonly shown: boolean }>(undefined)
  const last = useRef(style)
  useLayoutEffect(() => {
    const before = last.current
    last.current = style
    if (pose === undefined) return
    const send = (): void => {
      const own = tag()
      if (arrival !== undefined) arrival.current = own === undefined ? send : undefined
      if (own === undefined) { sent.current = undefined; return }
      const shown = style.display !== 'none'
      const plays = shown ? style.driven?.key ?? '' : ''
      const known = sent.current?.tag === own ? sent.current : undefined
      if (known === undefined ? pose.key === REST_KEY && plays === '' : known.pose === pose.key && known.plays === plays) {
        sent.current = { tag: own, pose: pose.key, plays, shown }
        return
      }
      sent.current = { tag: own, pose: pose.key, plays, shown }
      const from = poseOf(before)
      // The motion may only now have come to a view React Native had placed: it starts from there.
      const joins = known === undefined && before !== style && before.display !== 'none' && from !== undefined
      if (joins) moveView(own, from)
      const timings = [style.driven?.placing, style.driven?.fading, ...(style.driven?.plays ?? []).filter(play => play.count >= 0).map(play => play.timing)]
      // What the movement brings into view hears of it, though no layout changes.
      checkVisibility()
      busyFor(QUIET_MS + Math.max(0, ...timings.map(timing => timing === undefined ? 0 : timing.ms + timing.delayMs)))
      const { placing, fading, softening } = (known?.shown === true || joins) && shown ? style.driven ?? {} : {}
      moveView(own, {
        ...pose, ...placing === undefined ? {} : { placing }, ...fading === undefined ? {} : { fading }, ...softening === undefined ? {} : { softening },
        ...before.driven === undefined ? {} : { back: { placing: before.driven.placing, fading: before.driven.fading, softening: before.driven.softening } },
        ...plays === (known?.plays ?? '') ? {} : { replay: true, plays: plays === '' ? [] : style.driven?.plays ?? [] }, flat: style.box.boxShadow === undefined,
        // `turns-alone`: a change that only happens to fall together with a sidebar's, as a row's mark at the tap that chose it.
        ...style.css['turns-alone'] === undefined ? {} : { alone: true },
      })
    }
    send()
  })
  return drives
}
/** Native text gives a box in a line no margins beside it; one without paint of its own holds them inside instead. */
function spaced<Box extends object>(box: Box): Box {
  const { marginLeft, marginRight, paddingLeft, paddingRight, width, backgroundColor, borderLeftWidth } = box as Record<string, unknown>
  const px = (value: unknown): number => typeof value === 'number' ? value : 0
  if ((px(marginLeft) <= 0 && px(marginRight) <= 0) || width !== undefined || (backgroundColor !== undefined && backgroundColor !== 'transparent') || px(borderLeftWidth) > 0) return box
  return { ...box, marginLeft: 0, marginRight: 0, paddingLeft: px(paddingLeft) + px(marginLeft), paddingRight: px(paddingRight) + px(marginRight) }
}

/** Whether a parent is a fixed box from edge to edge: a fixed box in it stands where the window would put it, and in the parent's own layer. */
function coversWindow(parent: DomElement): boolean {
  const css = parent.computedCss?.()
  return css?.['position'] === 'fixed' && ['top', 'right', 'bottom', 'left'].every(side => Number.parseFloat(css[side] ?? '') === 0)
}

/**
 * Whether an animation has a box start out clear. It is mounted so: the native side starts the fade once the view is
 * there, and a frame drawn before that would show the box as it ends up.
 */
function startsHidden(style: Computed): boolean {
  return style.driven?.plays?.some(play => !play.reverse && (play.before || play.timing.delayMs === 0) && play.frames.find(frame => frame.opacity !== undefined)?.opacity === 0) ?? false
}
/** How long after a movement or a touch the next one is likely. */
export const QUIET_MS = 250
const REST_KEY = JSON.stringify({ place: { xPart: 0, x: 0, yPart: 0, y: 0, scaleX: 1, scaleY: 1, rotate: 0 }, opacity: 1, blur: 0 })

/** Hold a changed value back for a time, as a transition of a property that has no values in between. */
function useLagging<Value>(value: Value, lag: number): Value {
  const shown = useRef(value)
  const [, refresh] = useReducer((count: number) => count + 1, 0)
  const late = lag > 0 && value !== shown.current
  useLayoutEffect(() => {
    if (!late) { shown.current = value; return }
    const change = (): void => {
      const left = slideLeft(lag)
      if (left > 0) { timer = setTimeout(change, left); return }
      shown.current = value
      refresh()
    }
    let timer = setTimeout(change, lag)
    return () => { clearTimeout(timer) }
  }, [late, value, lag])
  return late ? shown.current : value
}

/** Keep a view's `mask-image` on it. */
function useMask(tagFor: () => number | undefined, mask: Mask | undefined): void {
  const worn = useRef<Mask | undefined>(undefined)
  useLayoutEffect(() => {
    if (worn.current === mask) return
    const tag = tagFor()
    if (tag === undefined) return
    worn.current = mask
    maskView(tag, mask ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the tag is read when the mask changes
  }, [mask])
}

/** Whether a mounted box's content has one width only, which CSS never squeezes it below: controls, icons, single lines. */
function isFirm(element: DomElement): boolean {
  let some = false
  for (const child of element.childElements) {
    const style = child.node === undefined ? undefined : compute(child.node)
    if (style === undefined || style.box.position === 'absolute' || style.display === 'none') continue
    some = true
    if (typeof style.box.width === 'number' || child.localName === 'svg' || child.localName === 'img' || /^(?:nowrap|pre)$/u.test(style.css['white-space'] ?? '')) continue
    if (style.scrollX || style.box.overflow === 'hidden' || (style.text !== undefined && child.childElements.size === 0) || !isFirm(child)) return false
  }
  return some
}

/** Characters below which a chip of code fits in a line of any screen. */
const SHORT_CHIP = 14
/**
 * The chips of code wider than the line they are written in: CSS gives such a box lines of its own.
 * @param element - The mounted block that holds the line.
 * @param style - Its style.
 * @param items - Its children; one that draws nothing leaves the line alone.
 * @returns their places among the children that are not text, or '' for none.
 */
function wideChips(element: DomElement, style: Computed, items: readonly ReactNode[]): string {
  let found = ''
  let room: number | undefined
  let index = -1
  for (const child of element.childElements) {
    index++
    const chip = child.localName === 'code' ? child : child.childElements.size === 1 ? [...child.childElements][0] : undefined
    if (chip?.localName !== 'code' || chip.node === undefined) continue
    const text = chip.textContent
    if (text.length < SHORT_CHIP) continue
    const own = compute(chip.node)
    if (own.display !== 'inline-flex') continue
    const px = (value: unknown): number => typeof value === 'number' ? value : 0
    room ??= element.getBoundingClientRect().width - px(style.box.paddingLeft) - px(style.box.paddingRight)
    let width = px(own.box.paddingLeft) + px(own.box.paddingRight)
    // A fixed-width face: 0.6 em a character, 1 em for a wide one.
    for (const sign of text) width += (sign >= '\u1100' ? 1 : 0.6) * own.fontSize + px(own.text.letterSpacing)
    if (room > 0 && width > room) found += `,${index}`
  }
  return found === '' || items.filter(item => !isText(item)).length !== index + 1 ? '' : `${found},`
}

const CONTENT_KEYS = new Set(['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'rowGap', 'columnGap', 'flexDirection', 'alignItems', 'justifyContent', 'flexWrap', 'alignContent'])

/** Split a scrolling box: spacing and arrangement belong to the content that moves inside it. */
const scrollParts = new WeakMap<object, { outer: object; inner: object }>()
function scrollStyles(box: Record<string, unknown>, across: boolean): { outer: object; inner: object } {
  let parts = scrollParts.get(box)
  if (parts === undefined) {
    const outer: Record<string, unknown> = {}
    // The content fills the box. Not with a `minWidth` of 100%: natively that is measured against what is around the box, which lets a narrow box scroll past its content.
    const inner: Record<string, unknown> = { flexGrow: 1, ...across && box['flexDirection'] === undefined ? { flexDirection: 'column' } : {} }
    for (const key in box) (CONTENT_KEYS.has(key) ? inner : outer)[key] = box[key]
    // React Native gives a scroll view `flexGrow: 1`; the web box only grows when its CSS says so.
    outer['flexGrow'] ??= 0
    // Only a scrolling box lets its content be longer than itself; one that clips measures it as at most its own size.
    outer['overflow'] = 'scroll'
    parts = { outer, inner }
    scrollParts.set(box, parts)
  }
  return parts
}

/** Column tracks of a grid whose items flow into rows. */
function gridTracks(template: string): readonly { grow: number; basis: number | undefined }[] {
  const expanded = template.replaceAll(/repeat\((\d+),\s*((?:[^()]|\([^()]*\))+)\)/gu, (_match, count: string, track: string) => Array.from({ length: Number(count) }, () => track).join(' '))
  const auto = /repeat\(auto-(?:fit|fill),\s*minmax\((\d+)px,/u.exec(expanded)
  if (auto !== null) return Array.from({ length: Math.max(1, Math.floor((getEnv().width - 32) / Number(auto[1]))) }, () => ({ grow: 1, basis: 0 }))
  return split(expanded).map((track) => {
    const fraction = /([\d.]+)fr\)?$/u.exec(track)
    if (fraction !== null) return { grow: Number(fraction[1]), basis: 0 }
    const fixed = /^([\d.]+)px$/u.exec(track)
    return { grow: 0, basis: fixed === null ? undefined : Number(fixed[1]) }
  })
}

/** Whether every item of a grid lies on its first cell, one over the other. */
function isPile(style: Computed, node: StyleNode, items: readonly ReactNode[]): boolean {
  // Asked of every row and column: only a grid's items are looked at.
  if (style.columns !== undefined || items.length < 2 || !/grid$/u.test(style.display)) return false
  const known = items.map(child => childDisplay(node, child))
  return known.some(item => item?.css['grid-area'] === '1 / 1') && known.every(item => item === undefined || item.css['grid-area'] === '1 / 1')
}
/** Whether a pile is as wide as the widest of its items. */
function fitsAll({ fits, box }: Computed): boolean { return fits && box.justifyContent === undefined }
/**
 * Lay the items of a pile over the first, which gives the cell its size. Where the cell fits its items, the others stand
 * at the top of the column ({@link PILED} turns it around) and give back the height they take, so each counts for the
 * width alone. Without height of their own, their text would be measured in none.
 */
function pile(items: readonly ReactNode[], style: Computed): ReactNode {
  const { flexDirection, alignItems, justifyContent } = style.box
  const over = fitsAll(style) ? { height: 1000, marginBottom: -1000, flexShrink: 0 } : [VEIL, { flexDirection, alignItems, justifyContent }]
  return keyed(items).map((item, index) => index === 0 ? item : <View key={`over-${index}`} pointerEvents="box-none" style={over as never}>{item}</View>)
}
const PILED = { flexDirection: 'column-reverse' } as const
function gridRows(children: ReactNode, style: Computed): ReactNode {
  const tracks = gridTracks(style.columns ?? '')
  if (tracks.length < 2) return children
  const items = flatten(children)
  const rows: ReactNode[] = []
  for (let at = 0; at < items.length; at += tracks.length) {
    rows.push(
      <View key={at} style={{ flexDirection: 'row', columnGap: style.box.columnGap as number, alignItems: (style.css['align-items'] === 'center' ? 'center' : style.css['align-items'] === 'start' ? 'flex-start' : 'stretch') }}>
        {tracks.map((track, index) => (
          <View key={index} style={{ flexGrow: track.grow, flexShrink: track.grow > 0 ? 1 : 0, ...track.basis === undefined ? {} : { flexBasis: track.basis }, minWidth: 0 }}>{items[at + index]}</View>
        ))}
      </View>,
    )
  }
  return rows
}

/** The element whose box holds this one's; `display: contents` elements between them have none. */
function boxParent(element: DomElement): DomElement {
  let parent = element.parentElement ?? document.body
  while (parent.node !== undefined && compute(parent.node).display === 'contents' && parent.parentElement !== null) parent = parent.parentElement
  return parent
}

/** Hold a `position: sticky` box at its scroller's edge; the native side places it before each frame. */
function useSticky(element: DomElement, sticky: Computed['sticky'], side: string | undefined): void {
  const top = sticky?.top
  const bottom = sticky?.bottom
  useLayoutEffect(() => {
    const tag = tagOf(element.native)
    if (tag === undefined || (top === undefined && bottom === undefined)) return
    // It stays within the box around it, which therefore has to be a view of its own.
    const holder = boxParent(element)
    if (holder.scrollPart === undefined && !holder.solid) { holder.solid = true; holder.update?.() }
    stickView(tag, { ...top === undefined ? {} : { top }, ...bottom === undefined ? {} : { bottom } })
    return () => { stickView(tag, null) }
  }, [element, top, bottom])
  // `slides-off` names the side a finger can pull an open sidebar to.
  useLayoutEffect(() => {
    const tag = side === undefined ? undefined : tagOf(element.native)
    if (tag === undefined || side === undefined) return
    slideView(tag, side)
    return () => { slideView(tag, null) }
  }, [element, side])
}

/** The boxes that ride the keyboard. */
const riders = new Set<DomElement>()

/**
 * Whether a box that rides the keyboard holds the element, so that the keyboard's motion needs no layout of the page.
 * @param element - the element the keyboard writes to.
 * @returns false where none does.
 */
export function ridesKeyboard(element: DomElement | null): boolean {
  for (let at = element; at !== null; at = at.parentElement) if (riders.has(at)) return true
  return false
}

/** `rides-keyboard`: the native side holds the box's foot on the keyboard's upper edge while the keyboard moves. */
function useRides(element: DomElement, rides: boolean): void {
  useLayoutEffect(() => {
    const tag = rides ? tagOf(element.native) : undefined
    if (tag === undefined) return
    riders.add(element)
    rideView(tag, true)
    return () => { riders.delete(element); rideView(tag, false) }
  }, [element, rides])
}

/** `row-key` and `row-chars`: what a windowed row says of itself, each as `attr(<name>)`; `row-key: index` is its place. */
function rowHint(css: Computed['css'], props: Props): { key?: string | undefined; chars?: number | undefined } {
  const told = (text: string | undefined): unknown => { const name = /^attr\(([\w-]+)\)$/u.exec(text ?? '')?.[1]; return name === undefined ? undefined : props[name] }
  const key = css['row-key'] === 'index' ? 'index' : told(css['row-key'])
  const chars = Number(told(css['row-chars']))
  return { key: typeof key === 'string' && key !== '' ? key : undefined, chars: Number.isFinite(chars) && chars > 0 ? chars : undefined }
}

/** `keeps-rows`: hold the row at the top edge of the scroller around a list natively, whatever changes height above it. */
function useKeptRows(element: DomElement, keeps: boolean): void {
  useLayoutEffect(() => {
    const tag = keeps ? tagOf(element.native) : undefined
    if (tag === undefined) return
    keepRows(tag)
    let scroller = element.parentElement
    while (scroller !== null && scroller.scrollPart === undefined) scroller = scroller.parentElement
    if (scroller !== null) scroller.keepsRows = true
  }, [element, keeps])
}

/** `marks-ends`: say in `data-fade` at which ends a sideways strip has more, as `left`, `right` or `both`. */
function useMarkedEnds(element: DomElement, marks: boolean): void {
  useLayoutEffect(() => {
    if (!marks) return
    const mark = (): void => {
      const { scrollLeft, clientWidth, scrollWidth } = element
      if (clientWidth === 0) return
      const right = scrollLeft + clientWidth < scrollWidth - 1
      const ends = scrollLeft > 1 ? right ? 'both' : 'left' : right ? 'right' : undefined
      if (ends === undefined) element.removeAttribute('data-fade')
      else element.setAttribute('data-fade', ends)
    }
    element.addEventListener('scroll', mark)
    element.contentListeners.add(mark)
    const observer = new LayoutObserver(mark)
    observer.observe(element)
    return () => { element.removeEventListener('scroll', mark); element.contentListeners.delete(mark); observer.disconnect() }
  }, [element, marks])
}

const LISTENED = ['onClick', 'onPointerDown', 'onPointerUp', 'onPointerMove', 'onMouseDown', 'onContextMenu', 'onTouchStart', 'onTouchMove', 'onTouchEnd', 'onDoubleClick', 'href'] as const
const ROLES: Readonly<Record<string, string>> = { button: 'button', a: 'link', h1: 'header', h2: 'header', h3: 'header', img: 'image' }

/** Longest transition or animation time in ms, after which the matching end event is due. */
function motionEnd(value: unknown, delays: unknown): number {
  const ms = (text: unknown): number => typeof text !== 'string' ? 0 : Number.parseFloat(text) * (text.endsWith('ms') ? 1 : 1000)
  return Array.isArray(value) ? Math.max(0, ...value.map((entry, index) => ms(entry) + ms((delays as unknown[] | undefined)?.[index]))) : 0
}

/** Native views for custom elements, by tag. */
export const natives = new Map<string, ComponentType<{ readonly element: DomElement }>>()

/** An element the page made and appended itself. */
function MadeElement({ element }: { element: DomElement }): ReactNode {
  const { class: className, style: _style, ...attributes } = element.attributes
  const children = [...element.ownText === '' ? [] : [element.ownText], ...madeOf(element)]
  return <HostElement tag={element.localName} made={element} props={{ ...attributes, ...className === undefined ? {} : { className }, children } as Props} />
}
const madeKeys = new WeakMap<DomElement, number>()
let madeCount = 0
function madeOf(element: DomElement): ReactNode[] {
  return element.made.map((child) => {
    if (child.localName === '#text') return child.ownText
    let key = madeKeys.get(child)
    if (key === undefined) madeKeys.set(child, key = madeCount++)
    return <MadeElement key={`made-${String(key)}`} element={child} />
  })
}

function HostElement({ tag, props: asked, made }: { tag: string; props: Props; made?: DomElement }): ReactNode {
  const again = useRef(false)
  if (process.env.EXPO_PUBLIC_AEVEN_INSPECT === '1') countRender(tag, asked, again)
  const around = use(SurroundingsContext) ?? bodySurroundings()
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const [element] = useState(() => made ?? new DomElement(tag))
  element.update = rerender
  // What the page appended to a React element follows React's own children.
  const props = made !== undefined || element.made.length === 0 ? asked : { ...asked, children: [...flatten(asked.children), ...madeOf(element)] }
  const [focused, setFocused] = useState(false)
  element.props = props
  element.parentElement = around.element

  const { ref } = props
  const className = element.attributes['class'] ?? (typeof props['className'] === 'string' ? props['className'] : '')
  const attributes = relevantAttributes(props)
  for (const name in element.attributes) if (name !== 'class') Object.assign(attributes, relevantAttributes({ [name]: element.attributes[name] }))
  const html = (props['dangerouslySetInnerHTML'] as { __html?: string } | undefined)?.__html
  const markedUp = html === undefined ? props.children : markup(html, elementType)
  const given = flatten(markedUp)
  const state = (focused ? FOCUS : 0) | (given.length === 0 ? EMPTY : 0)
  const inline = inlineOf(props['style'], element.inlineStyle)
  const nodeUnder = (parent: StyleNode): StyleNode => parent.child(tag, className, attributes, state | element.flags, element.place, inline)
  let node = nodeUnder(around.element.node as StyleNode)
  let style = compute(node)
  if (element.nodeUnder === undefined) {
    const before = around.element.childElements.expect(element)
    element.first = before.length
    // The box before it is drawn first, blurs and all. A box that became a layer later would mount what is in it anew.
    if (before.at(-1)?.blursNext === true) element.under = true
    if (node.needsPosition() || style.collapses) {
      element.place = placeIn(before, before.length, tag === 'li' || node.needsCount(), node.behind())
      node = nodeUnder(around.element.node as StyleNode)
      style = compute(node)
    }
  }
  element.nodeUnder = nodeUnder
  element.node = node
  element.drawn = drawing(node)
  // Far rows of a long list hold their height without their content.
  // `eases-display`: a box that comes or goes with `display` does so in a native layout animation, and what stands below
  // it slides to its place: the steps of a turn folding under their header.
  const gone = style.display === 'none'
  const wasGone = useRef(gone)
  if (wasGone.current !== gone) { wasGone.current = gone; if (style.css['eases-display'] !== undefined) LayoutAnimation.configureNext(EASED_DISPLAY) }
  const held = useRow(element, around.element, (style.css['content-visibility'] === 'auto' || style.css['rests'] !== undefined) && given.length > 0, style.css['rests'] !== undefined, style.display === 'none', typeof style.box.height === 'number' ? style.box.height : undefined, parseFloat(style.css['contain-intrinsic-block-size'] ?? '') || LIKELY, rowHint(style.css, props))
  const children = held === undefined ? markedUp : undefined
  const items = held === undefined ? given : []

  useImperativeHandle(ref, () => element, [element])
  useLayoutEffect(() => {
    const parent = around.element
    parent.childElements.add(element)
    const untrack = trackMounted(element)
    element.plug(true)
    return () => { parent.childElements.delete(element); untrack(); element.plug(false) }
  }, [element, around.element])

  // Sibling rules (`:first-child`, `+`) need the element's place, which only the mounted tree knows.
  const positioned = node.needsPosition() || element.place !== undefined || style.collapses
  const exact = tag === 'li' || node.needsCount()
  useLayoutEffect(() => {
    if (!positioned) return
    element.takePlace = () => {
      const before = element.place
      const place = placeOf(element, exact)
      if (place === undefined || (before !== undefined && before.index === place.index && before.last === place.last && before.above === place.above && before.behind === place.behind && before.previous?.signature === place.previous?.signature)) return false
      element.place = place
      return true
    }
    // A list item draws its number itself.
    element.replaced = () => { if (restyle(element)) followPlace(element.nextElementSibling); if (tag === 'li') element.update?.() }
    if (around.element.childElements.settled) around.element.childElements.ask()
    return () => { element.takePlace = undefined; element.replaced = undefined }
  }, [positioned, exact, element, around.element, tag])
  // `+` rules and collapsing margins read the sibling before; tell the one after when this one restyles.
  useLayoutEffect(() => {
    const before = element.passed
    element.passed = node
    if (before === undefined || before === node) return
    const reach = reachOf(before, compute(before), node, style)
    // The effects of the element around run after this one's: a change that came from there is told once, from there.
    const outer = element.parentElement
    const around = outer?.passed === undefined || outer.held === undefined || outer.passed === outer.held ? undefined : reachOf(outer.passed, compute(outer.passed), outer.held, compute(outer.held))
    if (reach !== null) passOn(element, reach, around)
    followPlace(element.nextElementSibling)
  }, [node, style, element])
  // Runs after every child's effects: the children are in, in order.
  useLayoutEffect(() => { element.childElements.settle() }, [element])

  const [latched] = useState(style.moving)
  const faded = useRef(false)
  const moving = latched && style.moving
  const sticks = style.sticky !== undefined
  useSticky(element, style.sticky, style.css['slides-off'])
  useKeptRows(element, style.css['keeps-rows'] !== undefined)
  useRides(element, style.css['rides-keyboard'] !== undefined)
  useMarkedEnds(element, style.css['marks-ends'] !== undefined)
  element.isAside = style.css['stands-aside'] !== undefined
  const mover = useRef<ComponentRef<typeof View>>(null)
  // A box in a line of text is part of that text's view.
  const written = around.inText && (style.display === 'inline' || style.display === 'inline-block') && !hasBox(style)
  const own = (): number | undefined => tagOf(mover.current ?? element.native)
  const arrival = useRef<() => void>(undefined)
  const drives = useMotion(own, style, !sticks && !written, arrival)
  const [wrapped] = useState(drives)
  const [hidden] = useState(() => drives && startsHidden(style))
  const at = drives ? poseOf(style)?.place : undefined
  useInsertionEffect(() => {
    // Whoever measures a box in this commit's effects finds it where it is going to be.
    if (at === undefined || (at.x === 0 && at.xPart === 0 && at.y === 0 && at.yPart === 0)) shifted.delete(element)
    else shifted.set(element, at)
  }, [at, element])
  useInsertionEffect(() => () => { shifted.delete(element) }, [element])
  // A picture wears its own mask, or draws the same fade without one.
  const mask = tag === 'img' ? undefined : style.mask
  useMask(own, mask)
  const { fold } = style
  useLayoutEffect(() => {
    const tag = own()
    if (fold === undefined || tag === undefined) return
    busyFor(QUIET_MS + fold.timing.delayMs + fold.timing.ms)
    foldView(tag, fold)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one movement per change of direction, whatever else restyles
  }, [fold?.open])
  const [firm, setFirm] = useState(false)
  useLayoutEffect(() => { const next = style.yields && isFirm(element); if (next !== firm) setFirm(next) })
  const [wide, setWide] = useState('')
  useLayoutEffect(() => { const next = around.inText || style.flex || element.childElements.size === 0 || !items.some(isText) ? '' : wideChips(element, style, items); if (next !== wide) setWide(next) })
  const colored = moving ? style.box : still(style)
  const layer = useLagging(style.box.zIndex, style.lag)
  const posed = drives ? withoutPose(style, colored, hidden) : colored
  const plainBox = layer === style.box.zIndex ? posed : { ...posed, zIndex: layer }
  const line = around.element.baseline
  const seated = line === undefined || around.inText || !inFlow(style) || (style.css['align-self'] ?? 'auto') !== 'auto' ? plainBox : { ...plainBox, marginTop: line - firstBaseline(style, tag) + (typeof style.box.marginTop === 'number' ? style.box.marginTop : 0) }
  element.baseline = style.flex && style.css['align-items'] === 'baseline' && !(style.css['flex-direction'] ?? 'row').startsWith('column')
    ? Math.max(...items.map(child => { const known = childDisplay(node, child); return known === undefined || !inFlow(known) ? firstBaseline({ ...style, box: {} }, 'span') : firstBaseline(known, tags.get((child as ReactElement).type as never) ?? 'span') }), 0)
    : undefined
  // A box in a line of text stands on the baseline natively; CSS seats its own text there, or what `vertical-align` says.
  const inLine = around.inText && !written && !drives && style.box.position !== 'absolute' && style.display !== 'none' && style.display !== 'contents'
  const deep = inLine ? depth(style, tag, around.element.node === undefined ? style.fontSize : compute(around.element.node).fontSize, typeof style.box.height === 'number' ? style.box.height : undefined, typeof props['aria-label'] === 'string' && !items.some(isText)) - sag(paragraph(around.element) ?? style) + lowered(around.element) : 0
  const lined = inLine ? spaced(seated) : seated
  const sunk = deep === 0 ? lined : { ...lined, transform: [{ translateY: deep }, ...(lined.transform as object[] | undefined) ?? []] }
  const sized = firm ? { ...sunk, flexShrink: 0 } : sunk
  const cell = element.columnWidth === undefined ? sized : inColumn(sized, element.columnWidth)
  const box = held === undefined ? cell : { ...sized, height: held }
  useColumns(element, tag)
  const rendered = useRef(props)
  useLayoutEffect(() => { const before = rendered.current; rendered.current = props; noteProps(element, before, props) })
  const previousBox = useRef(style)
  /** The transitions whose end is still to be told, each with the change of style that started it. */
  const ending = useRef(new Map<string, object>())
  useLayoutEffect(() => {
    const before = previousBox.current
    previousBox.current = style
    if (before === style) return
    // A transition ends untold where its box goes, or where its property changed again; another property's goes on.
    if (style.display === 'none') ending.current.clear()
    else for (const property of ending.current.keys()) if (before.css[property] !== style.css[property]) ending.current.delete(property)
    if (typeof rendered.current['onTransitionEnd'] !== 'function' && !element.hasListener('transitionend')) return
    const rows = transitionRows(style.css).filter(row => row.property === 'all' || before.css[row.property] !== style.css[row.property] || (before.css[row.property] === undefined && /^(?:background|border|margin|padding|inset|flex|font)/u.test(row.property)))
    if (rows.length === 0) return
    const after = Math.max(...rows.map(row => milliseconds(row.duration) + milliseconds(row.delay))) + MOUNTING_MS
    const change = {}
    for (const row of rows) ending.current.set(row.property, change)
    setTimeout(() => {
      for (const { property } of rows) {
        if (ending.current.get(property) !== change) continue
        ending.current.delete(property)
        dispatch(element, new DomEvent('transitionend', { bubbles: true, propertyName: property }))
      }
    }, after)
  }, [style, element])
  useLayoutEffect(() => { const told = ending.current; return () => { told.clear() } }, [element])
  // `@starting-style` has no native equivalent: a box whose entry fades on the web stands there at once, and its entry's
  // end is told to a page that waits for it. The native stylesheet names the property as `entered`.
  useLayoutEffect(() => {
    const property = previousBox.current.css['entered']
    if (property === undefined) return
    const timer = setTimeout(() => { dispatch(element, new DomEvent('transitionend', { bubbles: true, propertyName: property })) }, 0)
    return () => { clearTimeout(timer) }
  }, [element])
  const animation = style.css['animation'] ?? style.css['animation-name']
  useLayoutEffect(() => {
    if (animation === undefined || animation === 'none' || animation.includes('infinite')) return
    let ended = false
    const end = (): void => { if (ended) return; ended = true; dispatch(element, new DomEvent('animationend', { bubbles: true, animationName: split(animation)[0] })) }
    const tag = fold === undefined ? undefined : own()
    const deaf = tag === undefined ? undefined : onFolded(tag, end)
    const timer = setTimeout(end, Math.max(motionEnd(style.box['animationDuration'], style.box['animationDelay']), fold === undefined ? 0 : fold.timing.delayMs + fold.timing.ms + (deaf === undefined ? MOUNTING_MS : UNHEARD_MS), ...(style.driven?.plays ?? []).map(({ timing, count }) => timing.delayMs + timing.ms * Math.max(count, 0) + MOUNTING_MS)))
    return () => { clearTimeout(timer); deaf?.() }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one end event per animation, whatever else restyles
  }, [animation, element])

  // One function for the element's life: a new one each render would take the view away for the length of every commit,
  // and a sibling arriving in that commit finds its place among the others by their views.
  const attach = useCallback((native: unknown): void => { element.native = native as NativeHandle | null; if (native === null) return; noteArrived(); if (element.under) noteUnder(); owners.set(native as object, element); if (arrival.current !== undefined) queueMicrotask(() => { arrival.current?.() }) }, [element])
  const onLayout = element.layoutListeners.size === 0 ? undefined : (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    if (Math.abs(width - element.layout.width) < 0.1 && Math.abs(height - element.layout.height) < 0.1) return
    element.layout = { width, height }
    for (const listener of [...element.layoutListeners]) listener(width, height)
    checkVisibility()
  }

  // A picture loads while it is hidden: a page may show it only once it has.
  if (style.display === 'none' && tag !== 'img' && items.every(isText)) return null
  const listens = LISTENED.some(name => props[name] !== undefined)
  const clickable = props['onClick'] !== undefined || tag === 'button' || (tag === 'a' && props['href'] !== undefined)
  const label = props['aria-label']
  const shared = {
    ref: attach,
    ...onLayout === undefined ? {} : { onLayout },
    // A box that lets taps through is a view from its first render. One that becomes a view later, as the box around a
    // `position: sticky` one does, is created without the `pointer-events` it already had and takes the taps itself.
    ...listens || drives || sticks || style.box.pointerEvents !== undefined || style.css['folds'] !== undefined || style.css['keeps-rows'] !== undefined || style.css['rides-keyboard'] !== undefined || element.solid || mask !== undefined || typeof props['id'] === 'string' || onLayout !== undefined ? { collapsable: false } : {},
    ...clickable ? {
      accessible: true, accessibilityRole: (typeof props['role'] === 'string' ? ROLE_NAMES[props['role']] : undefined) ?? ROLES[tag] ?? 'button',
      accessibilityState: { disabled: props['disabled'] === true, ...typeof props['aria-expanded'] === 'boolean' ? { expanded: props['aria-expanded'] } : {}, ...typeof props['aria-checked'] === 'boolean' ? { checked: props['aria-checked'] } : {} },
      onAccessibilityTap: () => { element.click() },
    } : {},
    ...typeof label === 'string' ? { accessibilityLabel: label } : {},
    ...props['aria-hidden'] === true || props['aria-hidden'] === 'true' ? { importantForAccessibility: 'no-hide-descendants' as const, accessibilityElementsHidden: true } : {},
    ...typeof props['data-testid'] === 'string' ? { testID: props['data-testid'] } : {},
  }

  if (tag === 'br') return around.inText ? '\n' : <Text style={style.text as never}>{'\n'}</Text>
  if (tag === 'svg') return <SvgElement element={element} style={style} props={props} attach={attach} box={plainBox} moving={moving} />
  if (tag === 'input') {
    const type = props['type']
    const control = { element, style, box, props, shared }
    if (type === 'range') return <Range {...control} />
    if (type === 'checkbox' || type === 'radio') return <Check {...control} />
    if (type === 'file' || type === 'hidden') return null
  }
  const Native = natives.get(tag)
  if (Native !== undefined) return <View {...shared} style={[box, tag === 'avn-math' ? box.position === 'static' ? HOLDS : undefined : { overflow: 'hidden' }] as never}><Native element={element} /></View>
  if (tag === 'select') return <Select element={element} style={style} box={box} props={props} shared={shared} options={optionsOf(items)} />
  if (tag === 'video') return <Video element={element} style={style} box={box} props={props} shared={shared} />
  if (tag === 'audio') return <Sound element={element} style={style} box={box} props={props} shared={shared} />
  if (tag === 'iframe') return <Frame element={element} style={style} box={box} props={props} shared={shared} />
  if (tag === 'canvas') return <Canvas element={element} style={style} box={box} shared={shared} />
  if (tag === 'input' || tag === 'textarea') return <Field element={element} style={style} box={box} props={props} attach={attach} onLayout={onLayout} onFocused={setFocused} multiline={tag === 'textarea'} />
  if (tag === 'img') return <Picture element={element} style={style} box={box} props={props} shared={shared} />
  if (/^(?:style|script|meta|link|title|template|source|track|datalist|option)$/u.test(tag)) return null

  const before = contentful(node.pseudo('before'))
  const after = contentful(node.pseudo('after'))
  // CSS blurs what a box itself has painted along with what lies behind it. A native blur sees only the latter and would
  // cover the box's gradient, so the gradient goes over it.
  const veil = before !== undefined && compute(before).blur > 0 ? style.box['experimental_backgroundImage'] : undefined
  // What is hung on a box beside a line of its own text stays out of that text.
  const hung = (one: StyleNode | undefined, inText: boolean): boolean => inText && !around.inText && hasAbsolute(one)
  const inner = (inText: boolean, content: ReactNode): ReactElement => (
    <SurroundingsContext value={surroundings(element, inText)}>
      {before === undefined || hung(before, inText) ? null : <PseudoElement node={before} element={element} inText={inText} />}
      {veil === undefined ? null : <View pointerEvents="none" style={[VEIL, { experimental_backgroundImage: veil }] as never} />}
      {content}
      {after === undefined || hung(after, inText) ? null : <PseudoElement node={after} element={element} inText={inText} />}
      {element.portals === undefined ? null : <PortalContent element={element} />}
    </SurroundingsContext>
  )
  if (style.display === 'contents') return inner(around.inText, children)

  const content: ReactNode = children
  // Each child keeps its place, so a word stays mounted as others join it.
  const texts = (value: ReactNode): ReactNode => typeof value === 'string' ? collapse(value, style.css) : Array.isArray(value) ? (value as ReactNode[]).map(texts) : value

  // Inside a line of text, inline content continues the line and anything else is an inline box.
  if (written) {
    const fade = fadeOf(style)
    if ((fade !== undefined || faded.current)) {
      faded.current = true
      const plain = tag === 'span' && Object.keys(shared).length === 1 && style.box.backgroundColor === undefined && before === undefined && after === undefined && around.element.node !== undefined && sameProps(style.text, compute(around.element.node).text)
      return <FadingRun {...shared as object} fade={fade ?? NO_FADE} plain={plain} style={{ ...style.text, ...inlinePaint(style) } as object}>{inner(true, texts(content))}</FadingRun>
    }
    return <Text {...shared} style={[style.text, inlinePaint(style)] as never}>{inner(true, texts(content))}</Text>
  }

  const list = arrange(node, style, items)
  const dropped = list.length !== items.length
  const strings = list.some(isText)
  const known = strings || style.flex ? undefined : list.map(child => childDisplay(node, child))
  const inlineRun = known !== undefined && known.length > 0 && known.every(child => child !== undefined && child.inline)
  const textRun = !style.flex && (strings || (inlineRun && known.every(child => child?.display === 'inline')))
  const marker = tag === 'li' ? listMarker(style, element) : undefined

  // Letters taller than their line stick out of the box on both sides, as in CSS; natively they are cut at it, so it is drawn larger than it counts.
  const height = style.text.lineHeight as number | undefined
  const out = height !== undefined && height < style.fontSize * 1.18 ? Math.ceil((style.fontSize * 1.3 - height) / 2) : 0
  // A line of next to no height draws nothing natively; it gets one, and gives it back around itself.
  const oneLine = height !== undefined && height < style.fontSize / 2 ? { lineHeight: height + 2 * out, marginVertical: -out }
    : out > 0 ? { paddingVertical: out, marginVertical: -out } : { minHeight: height }
  const piled = style.flex && isPile(style, node, list)
  let body: ReactElement
  if (strings && !style.flex && (wide !== '' || list.some(child => isBlock(childDisplay(node, child))))) {
    // Text beside blocks: each stretch of inline content is a line box of its own between them.
    const runs: ReactNode[][] = []
    const chips = new Set<ReactNode[]>()
    let open = false
    let index = -1
    for (const child of list) {
      if (!isText(child)) index++
      const chip = !isText(child) && wide.includes(`,${index},`)
      const block = chip || isBlock(childDisplay(node, child))
      if (block || !open) runs.push([child])
      else runs.at(-1)?.push(child)
      if (chip) chips.add(runs.at(-1) as ReactNode[])
      open = !block
    }
    body = inner(false, runs.map((run, index) => chips.has(run) ? <View key={`run-${index}`}>{run[0]}</View> : run.some(isText) || !isBlock(childDisplay(node, run[0]))
      ? run.every(isBlank) ? null : <SurroundingsContext key={`run-${index}`} value={surroundings(element, true)}><Text selectable={style.selectable} style={style.text as never}>{lead(node, run)}{keyed(run.map((child, at) => typeof child === 'string' ? collapse(at === 0 ? child.trimStart() : child, style.css) : child))}</Text></SurroundingsContext>
      : <Fragment key={`run-${index}`}>{run[0]}</Fragment>))
  } else if (textRun) {
    const Run = moving ? AnimatedText : Text
    const lines = style.lines === undefined ? {} : { numberOfLines: style.lines, ellipsizeMode: 'tail' as const }
    // A button centres its text in the height it is given; a text view of that height starts at its top.
    const seated = tag === 'button' && (box.height !== undefined || box.minHeight !== undefined)
    const plain = !seated && !around.inText && style.blur === 0 && !hazes(style) && marker === undefined && !style.scrollX && !style.scrollY && !hasAbsolute(before, after)
    const words = inner(true, <>{lead(node, items)}{texts(keepsFeeds(style.css) ? untailed(content) : content)}</>)
    if (plain) return <Run {...shared} {...lines} selectable={style.selectable} style={[style.text, lineKept(style, list), box] as never}>{words}</Run>
    const line = <Text {...lines} selectable={style.selectable} style={[style.text, seated ? oneLine : undefined] as never}>{words}</Text>
    body = !hung(before, true) && !hung(after, true) ? line : (
      <>
        {hung(before, true) ? <PseudoElement node={before as StyleNode} element={element} inText={false} /> : null}
        {line}
        {hung(after, true) ? <PseudoElement node={after as StyleNode} element={element} inText={false} /> : null}
      </>
    )
  } else if (style.flex) {
    const wrapped = strings
      ? list.map((child, index) => isText(child)
        ? <Text key={`text-${index}`} style={[style.text, oneLine, { flexShrink: 1 }] as never} {...style.lines === undefined ? {} : { numberOfLines: style.lines }}>{collapse(String(child), style.css)}</Text>
        : isValidElement(child) && child.key === null ? <Fragment key={`item-${index}`}>{child}</Fragment> : child)
      : dropped ? unspaced(children) : children
    body = inner(false, style.columns !== undefined ? gridRows(wrapped, style) : piled ? pile(list, style) : wrapped)
  } else body = inner(false, dropped ? unspaced(content) : content)

  // Inline boxes in a block sit side by side and wrap, as they do on a line.
  const spanning = style.display === 'inline' && !around.inText && list.some(child => isBlock(childDisplay(node, child)))
  const arranged = spanning ? [box, { alignSelf: 'stretch' }] : inlineRun && !textRun && known.length > 1
    ? [box, { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: style.css['text-align'] === 'center' ? 'center' : 'flex-start' }]
    // A button centres its content down its height, and across it what is in a line; a block in it starts at its edge.
    : tag === 'button' && !style.flex ? [box, textRun || known?.some(isBlock) === true ? { justifyContent: 'center' } : { alignItems: 'center', justifyContent: 'center' }] : box
  // What is as wide as its words in a row that cuts it off sticks out of the row. Natively only a scrolling box leaves its content that room.
  const roomy = style.flex && box.overflow === 'hidden' && !(style.css['flex-direction'] ?? 'row').startsWith('column') && list.some(child => childDisplay(node, child)?.css['width'] === 'max-content')
  const blurred = style.blur > 0 || hazes(style) ? <Backdrop element={element} style={style} /> : null
  // What is hung in the box here is placed by it, which a `static` box natively leaves to one around it.
  const holding = (marker !== undefined || piled) && style.box.position === 'static' ? [arranged, HOLDS, piled && fitsAll(style) ? PILED : undefined] : roomy ? [arranged, ROOMY] : arranged

  let view: ReactElement
  if (style.scrollX || style.scrollY) {
    const across = style.scrollX && !style.scrollY
    const { outer, inner: innerStyle } = scrollStyles(box as Record<string, unknown>, across)
    const owner = style.css['scroll-owner'] === 'parent' ? boxParent(element) : element
    owner.scrollPart = element
    const behind = Platform.OS === 'android' && owner !== element
    // Android leaves a sideways scroller where it was when its content gets narrower, and reports no scroll for the way back.
    const clamp = (): void => {
      const end = Math.max(0, owner.scroll.width - element.layout.width)
      if (!across || element.layout.width === 0 || owner.scrollLeft <= end + 0.5) return
      owner.scrollLeft = end
      dispatch(owner, new DomEvent('scroll'))
    }
    view = (
      <ScrollView
        {...shared} style={behind ? BEHIND_FILL : latched || wrapped ? MOVED_FILL : outer} contentContainerStyle={innerStyle} horizontal={across} nestedScrollEnabled
        showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
        // Android would scroll to where a focused field lies in the layout, which for a field in a `position: sticky` box
        // is not where it is drawn. The field asks for its own place instead (`Field`).
        scrollsChildToFocus={false}
        // As a browser's inner scrollers. Android's stretch past the end crashes its renderer around a masked layer.
        overScrollMode="never"
        onLayout={(event) => {
          onLayout?.(event)
          element.layout = { width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height }
          clamp()
        }}
        onContentSizeChange={(width, height) => {
          owner.scroll.width = width
          owner.scroll.height = height
          clamp()
          for (const listener of [...owner.contentListeners]) listener()
          checkVisibility()
        }}
        onScroll={({ nativeEvent: { contentOffset, contentSize } }) => { owner.scrolled(contentOffset, contentSize); dispatch(owner, new DomEvent('scroll')); checkVisibility() }}
      >{blurred}{marker}{style.css['pans'] === 'both' ? <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" overScrollMode="never" style={SIDEWAYS} contentContainerStyle={AS_WIDE}>{body}</ScrollView> : body}</ScrollView>
    )
    // Its own motion belongs to a box around it.
    if (wrapped && !behind) view = <View ref={mover} collapsable={false} style={outer as never}>{view}</View>
    else if (latched && !behind) view = <AnimatedView style={outer as never}>{view}</AnimatedView>
    if (behind) view = <ConversationTarget scroller={element} style={outer}>{view}</ConversationTarget>
  } else {
    const Box = latched ? AnimatedView : element.under ? BackdropSource : View
    const ground = tintsHaze(style) ? [holding, CLEAR] : holding
    const drawn = veil === undefined ? ground : [ground, UNVEILED]
    // Only what stands above the baseline may make the line taller: the rest hangs out of a box as tall as that.
    const hangs = deep > 0
    view = <Box {...shared} style={(hangs ? [drawn, { transform: lined.transform, marginBottom: (typeof lined.marginBottom === 'number' ? lined.marginBottom : 0) - deep }] : drawn) as never}>{blurred}{marker}{body}</Box>
    // Native text gives a box in a line no margins beside it: a box around it holds them.
    if (hangs || (inLine && (Number(lined.marginLeft ?? 0) > 0 || Number(lined.marginRight ?? 0) > 0))) view = <View>{view}</View>
  }
  if (style.fixed && !coversWindow(around.element)) return <Portal container={document.body} keepSurroundings>{view}</Portal>
  if (style.css['position'] === 'absolute' && POPUP.test(`${style.css['animation'] ?? ''} ${style.css['animation-name'] ?? ''}`)) return <TopLayer element={element} inside={around.element}>{view}</TopLayer>
  // `lift` names the ancestor whose children a box is ordered among: natively `z-index` only orders siblings.
  const above = style.css['lift'] === undefined ? undefined : ancestorOf(element, style.css['lift'])
  return above === undefined ? view : <Portal container={above} keepSurroundings>{view}</Portal>
}

const HOLDS = { position: 'relative' } as const
const EASED_DISPLAY = LayoutAnimation.create(200, 'easeInEaseOut', 'opacity')
/** `pans: both`: a native scroller moves one way, so a box that scrolls both ways has one for its lines inside. */
const SIDEWAYS = { flexGrow: 0 } as const
const AS_WIDE = { minWidth: '100%', flexDirection: 'column' } as const

/** The animations every popup opens and closes with (ui-primitives PopupMotion.module.css). */
const POPUP = /\bavn-popup-/u
const topLayer = new WeakSet<DomElement>()
function inTopLayer(element: DomElement): boolean {
  for (let node: DomElement | null = element; node !== null; node = node.parentElement) if (topLayer.has(node)) return true
  return false
}

/**
 * Draws a popup over the whole app, at the place it has in it: the box that holds it has its inside where the one that
 * contains it lies. So it covers everything, and what it blurs is the finished app beneath. The box itself, borders and
 * all, is as large as the window: Android gives a touch to a view only inside its parents, and one outside a box as small
 * as a button would go to the native views below the popup.
 */
function TopLayer({ element, inside, children }: { element: DomElement; inside: DomElement; children: ReactNode }): ReactNode {
  // The first render comes before the element has its parent; what it is written inside is known.
  const anchor = anchorOf(inside)
  if (anchor !== undefined) topLayer.add(element)
  const [frame, setFrame] = useState(() => frameOf(anchor))
  // The box is sized by the window, so a window that changed draws it again even where the frame stayed.
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const sized = useRef(getEnv())
  const following = useRef<() => void>(undefined)
  useLayoutEffect(() => {
    const follow = (): void => {
      const now = getEnv()
      if (now.width !== sized.current.width || now.height !== sized.current.height) { sized.current = now; redraw() }
      const next = frameOf(anchor)
      // Between two commits a box has no view for a moment; it is still where it was.
      if (next !== undefined) setFrame(before => before !== undefined && before.left === next.left && before.top === next.top && before.width === next.width && before.height === next.height ? before : next)
    }
    following.current = follow
    // A box drawn in this same commit gets its view after the effects of what is inside it.
    if (frameOf(anchor) === undefined) queueMicrotask(follow)
    else follow()
  })
  useLayoutEffect(() => {
    const follow = (): void => { following.current?.() }
    window.addEventListener('resize', follow)
    return () => { window.removeEventListener('resize', follow) }
  }, [])
  // Without a box in the app to stand in, a popup is among the body's own already.
  if (anchor === undefined) return children
  return frame === undefined ? null : (
    <Portal container={document.body} keepSurroundings>
      <View pointerEvents="box-none" collapsable={false} style={around(frame)}>{children}</View>
    </Portal>
  )
}
/**
 * A box over the window whose inside, within its borders, is the frame. Its size is stated, not stretched to the room it
 * lies in: that room grows while the keyboard leaves, and a stretched box would move its inside along.
 */
function around({ left, top, width, height }: { left: number; top: number; width: number; height: number }): ViewStyle {
  const { width: across, height: down } = getEnv()
  const [right, bottom] = [across - left - width, down - top - height]
  return {
    position: 'absolute', left: Math.min(0, left), top: Math.min(0, top), width: across - Math.min(0, left) - Math.min(0, right), height: down - Math.min(0, top) - Math.min(0, bottom), borderColor: 'transparent',
    borderLeftWidth: Math.max(0, left), borderTopWidth: Math.max(0, top), borderRightWidth: Math.max(0, right), borderBottomWidth: Math.max(0, bottom),
  }
}
/** The box in the app that what is written inside an element is placed in. */
function anchorOf(inside: DomElement): DomElement | undefined {
  for (let node: DomElement | null = inside; node !== null; node = node.parentElement) {
    if (node.node !== undefined && node.native !== undefined && compute(node.node).box.position !== 'static') return node
  }
  return undefined
}
function frameOf(anchor: DomElement | undefined): { left: number; top: number; width: number; height: number } | undefined {
  if (anchor === undefined || anchor.native === null || anchor.native === undefined) return undefined
  const rect = anchor.getBoundingClientRect()
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
}

/** The nearest ancestor whose CSS module class has a name. */
function ancestorOf(element: DomElement, name: string): DomElement | undefined {
  for (let node = element.parentElement; node !== null; node = node.parentElement) if (node.className.split(' ').some(own => own.startsWith(`${name}_`))) return node
  return undefined
}

/** The app's own view, which popups over it blur on Android; iOS blurs whatever lies behind. */
export const behindPopups = createRef<ComponentRef<typeof View>>()

/** Whether a box's blur of what lies behind it fades in and out, and so stays there without strength. */
const hazes = (style: Computed): boolean => HazeView !== undefined && style.driven?.hazing !== undefined

/**
 * Whether a box's own colour is painted over such a blur instead of behind it, as a browser paints it. Behind it, the blur
 * would smear the colour into what lies around the box's rounded ends. A colour that moves stays with the box, which moves it.
 */
const tintsHaze = (style: Computed): boolean => style.blur > 0 && !style.moving && hazes(style)
const CLEAR = { backgroundColor: 'transparent' } as const

/** `backdrop-filter: blur()`. */
function Backdrop({ element, style }: { element: DomElement; style: Computed }): ReactNode {
  const android = Platform.OS === 'android'
  const conversation = useSyncExternalStore(subscribeConversation, readConversation)
  // An Android blur cannot draw a view it lies in: a popup blurs the finished app, a bar in the app the conversation, and
  // what lies in the conversation, or on a surface of its own, has nothing to blur.
  const target = coveredBehind(element, conversation?.scroller) ? undefined
    : container?.contains(element) === false || inTopLayer(element) ? behindPopups
      : conversation?.scroller.contains(element) === false ? conversation.view : undefined
  // A blur in a box held at the top shows the box that one lies over, as the title of a table does the table's rows.
  // That box becomes a layer a blur can show when the first blur asks for it.
  const held = BackdropView === undefined ? undefined : heldAround(element)
  if (held !== undefined) held.blursNext = true
  const under = held?.nextElementSibling ?? undefined
  const mounted = useSyncExternalStore(subscribeUnder, readUnder)
  const [tag, setTag] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (under !== undefined && !under.under) { under.under = true; under.update?.() }
    setTag(under !== undefined ? tagOf(under.native) ?? null : target === undefined ? null : findNodeHandle(target.current as never) ?? null)
  }, [target, under, mounted])
  const radius = style.box.borderRadius ?? style.box.borderTopLeftRadius
  // The box's own paint lies over the blur, which would cover it otherwise.
  const inset = typeof style.box.boxShadow === 'string' ? style.box.boxShadow.split(/,(?![^(]*\))/u).filter(shadow => /\binset\b/u.test(shadow)).join(',') : ''
  const tint = (
    <View style={[BLUR_FILL, {
      backgroundColor: style.box.backgroundColor, experimental_backgroundImage: style.box['experimental_backgroundImage'], borderRadius: radius, ...inset === '' ? {} : { boxShadow: inset },
    }] as never} />
  )
  if (BackdropView !== undefined) return tag === null ? null : (
    <>
      <BackdropView target={tag} sigma={style.blur} ground={processColor(groundOf(element)) as number} radius={typeof radius === 'number' ? radius : 0}
        share={typeof radius === 'string' && radius.endsWith('%') ? Number.parseFloat(radius) / 100 : 0} style={BLUR_FILL} pointerEvents="none" />
      {tint}
    </>
  )
  if (android) return null
  const dark = document.body.hasAttribute('data-ds-dark-theme')
  const strength = Math.min(1, style.blur / 25)
  // The haze fills its whole frame, so the view around it cuts it to the box's corners.
  if (HazeView !== undefined && hazes(style)) return (
    <View pointerEvents="none" style={[BLUR_FILL, { borderRadius: radius, overflow: 'hidden' }] as never}>
      <HazeView state={JSON.stringify({ strength, dark, timing: style.driven?.hazing })} style={BLUR_FILL} pointerEvents="none" />
      {tintsHaze(style) ? tint : null}
    </View>
  )
  return (
    <BlurView intensity={strength * 100} tint={dark ? 'dark' : 'light'} pointerEvents="none"
      style={[BLUR_FILL, { borderRadius: radius, overflow: 'hidden' }] as never}
    >{tint}</BlurView>
  )
}
const isOpaque = (color: unknown): color is string => typeof color === 'string' && !/^(?:transparent|rgba?\([^)]*[,/]\s*0?\.\d+\)|rgba\([^)]*,\s*0\))$/u.test(color)
/** How many views of boxes under a held one have mounted: such a view mounts after the blur that shows it, and again when it becomes a layer. */
let underMounted = 0
const underListeners = new Set<() => void>()
const readUnder = (): number => underMounted
const subscribeUnder = (listener: () => void): (() => void) => { underListeners.add(listener); return () => { underListeners.delete(listener) } }
function noteUnder(): void {
  underMounted++
  for (const listener of [...underListeners]) listener()
}
/** The `position: sticky` box an element lies in, which lies over the box after it while it is held at the top. */
function heldAround(element: DomElement): DomElement | undefined {
  for (let node: DomElement | null = element; node !== null && node !== document.body; node = node.parentElement) if (node.node !== undefined && compute(node.node).sticky?.top !== undefined) return node
  return undefined
}
/** The solid colour a box is seen on: its own, or that of an empty layer beside it that fills their parent, as a sidebar draws its panel. */
function surfaceOf(box: DomElement): string | undefined {
  const own = box.node === undefined ? undefined : compute(box.node).box.backgroundColor
  if (isOpaque(own)) return own
  for (const beside of box.parentElement?.children ?? []) {
    if (beside === box || beside.node === undefined || beside.children.length > 0) continue
    const { box: layer, css } = compute(beside.node)
    if (layer.position === 'absolute' && isOpaque(layer.backgroundColor) && css['top'] !== undefined && css['bottom'] !== undefined) return layer.backgroundColor
  }
  return undefined
}
/** Whether a surface between an element and the conversation hides what a blur would show: a solid one, or one that blurs itself. */
function coveredBehind(element: DomElement, scroller: DomElement | undefined): boolean {
  if (topLayer.has(element)) return false
  for (let node = element.parentElement; node !== null && node !== document.body; node = node.parentElement) {
    if (scroller !== undefined && node.contains(scroller)) return false
    if (surfaceOf(node) !== undefined || (node.node !== undefined && compute(node.node).blur > 0)) return true
    if (topLayer.has(node)) return false
  }
  return false
}
/** The colour a page shows behind an element where nothing else is drawn. */
function groundOf(element: DomElement): string {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const color = surfaceOf(node)
    if (color !== undefined) return color
  }
  const page = document.body.node === undefined ? undefined : compute(document.body.node).box.backgroundColor
  return typeof page === 'string' ? page : '#000'
}
type BlurTarget = ComponentRef<typeof View>
/** The conversation's scroller, over which the app's own bars, menus and sidebars lie. */
let conversationBehind: { readonly scroller: DomElement; readonly view: RefObject<BlurTarget> } | undefined
const conversationListeners = new Set<() => void>()
const readConversation = (): typeof conversationBehind => conversationBehind
const subscribeConversation = (listener: () => void): (() => void) => { conversationListeners.add(listener); return () => { conversationListeners.delete(listener) } }
function ConversationTarget({ scroller, style, children }: { scroller: DomElement; style: object; children: ReactNode }): ReactNode {
  const view = useRef<BlurTarget>(null)
  useLayoutEffect(() => {
    conversationBehind = { scroller, view: view as RefObject<BlurTarget> }
    for (const listener of [...conversationListeners]) listener()
    return () => {
      if (conversationBehind?.scroller !== scroller) return
      conversationBehind = undefined
      for (const listener of [...conversationListeners]) listener()
    }
  }, [scroller])
  return <BackdropSource ref={view} style={style as never}>{children}</BackdropSource>
}

/** The application's mount point, set by the root view. */
let container: DomElement | undefined
export function setContainer(element: DomElement): void { container = element }

/** A movement starts with the frame after the one that mounts its first values. */
const MOUNTING_MS = 34
/** How long to wait for a fold that should have told of its end. */
const UNHEARD_MS = 1000
const UNVEILED = { experimental_backgroundImage: undefined }
const VEIL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const
const NO_FADE = { duration: 0, delay: 0 }
// Under the content: natively a positioned view otherwise covers the ones in the flow.
const BEHIND_FILL = { flex: 1 } as const
const MOVED_FILL = { flexGrow: 1, flexShrink: 1 } as const
const BLUR_FILL = { position: 'absolute', zIndex: -1, top: 0, right: 0, bottom: 0, left: 0 } as const
const ROLE_NAMES: Readonly<Record<string, string>> = { button: 'button', menuitem: 'menuitem', menuitemradio: 'radio', menuitemcheckbox: 'checkbox', tab: 'tab', switch: 'switch', checkbox: 'checkbox', radio: 'radio', link: 'link', option: 'button' }

/** Element behind each native view, for touches that arrive with a native target. */
export const owners = new WeakMap<object, DomElement>()

const stillBoxes = new WeakMap<Computed, object>()
/** A box without its motion properties, for a plain view. */
function still(style: Computed): Computed['box'] {
  if (!style.moving) return style.box
  let box = stillBoxes.get(style)
  if (box === undefined) stillBoxes.set(style, box = Object.fromEntries(Object.entries(style.box).filter(([name]) => !/^(?:transition|animation)/u.test(name))))
  return box as Computed['box']
}

/** The styles of the block whose text an element's text runs in. */
function paragraph(element: DomElement): Computed | undefined {
  for (let at: DomElement | null = element; at !== null; at = at.parentElement) {
    const style = at.node === undefined ? undefined : compute(at.node)
    if (style !== undefined && (style.display !== 'inline' || hasBox(style))) return style
  }
  return undefined
}

/** How far the inline elements around a box in a line of text move it down: `top` of a `sup`. */
function lowered(element: DomElement): number {
  let down = 0
  for (let at: DomElement | null = element; at !== null; at = at.parentElement) {
    const style = at.node === undefined ? undefined : compute(at.node)
    if (style === undefined || style.display !== 'inline' || hasBox(style)) break
    if (style.box.position === 'relative') down += Number(style.box.top ?? 0) - Number(style.box.top === undefined ? style.box.bottom ?? 0 : 0)
  }
  return down
}

const places = [new WeakMap<DomElement, Surroundings>(), new WeakMap<DomElement, Surroundings>()] as const
/** One value per element, so its content renders again only for reasons of its own. */
function surroundings(element: DomElement, inText: boolean): Surroundings {
  const known = places[inText ? 1 : 0]
  let place = known.get(element)
  if (place === undefined) known.set(element, place = { element, inText })
  return place
}

/** Whether an inline element draws a box a text run cannot: size, padding, radius or border. */
function hasBox(style: Computed): boolean {
  const { box } = style
  return style.display === 'inline-block' && (box.width !== undefined || box.height !== undefined || box.paddingLeft !== undefined || box.borderTopWidth !== undefined)
}
function inlinePaint(style: Computed): object | null { return style.box.backgroundColor === undefined ? null : { backgroundColor: style.box.backgroundColor } }
function hasAbsolute(...nodes: (StyleNode | undefined)[]): boolean { return nodes.some(node => node !== undefined && compute(node).box.position === 'absolute') }

/** A cell as wide as its column, free to grow to the most it may be. */
function inColumn<Box extends object>(box: Box, width: number): Box {
  const { maxWidth, paddingLeft, paddingRight, boxSizing } = box as Record<string, unknown>
  const pads = boxSizing === 'content-box' ? Number(paddingLeft ?? 0) + Number(paddingRight ?? 0) : 0
  return { ...box, boxSizing: 'border-box', minWidth: width, maxWidth: typeof maxWidth === 'number' ? Math.max(width, maxWidth + pads) : maxWidth }
}

/** How much a cell holds: its characters by the size of its letters. */
function extentOf(cell: DomElement): number { return cell.textContent.length * (cell.node === undefined ? 1 : compute(cell.node).fontSize) }

/**
 * Give the cells of a table the width of their columns: the widest cell's, and a share of what the table has left, as a
 * browser lays a table out. The widths are set before the table is first shown.
 */
function useColumns(element: DomElement, tag: string): void {
  const widest = useRef<number[]>([])
  /** The cell each column is as wide as, with what it held then. */
  const holders = useRef<({ readonly cell: DomElement; readonly extent: number } | undefined)[]>([])
  // The room to share is the box around the table, which has no width yet when the table is first laid out.
  const [, shareAgain] = useReducer((count: number) => count + 1, 0)
  useLayoutEffect(() => {
    const around = tag === 'table' ? element.parentElement : null
    if (around === null) return
    const observer = new LayoutObserver(shareAgain)
    observer.observe(around)
    return () => { observer.disconnect() }
  }, [element, tag])
  useLayoutEffect(() => {
    if (tag !== 'table') return
    const rows = element.children.flatMap(part => part.localName === 'tr' ? [part] : part.children.filter(row => row.localName === 'tr')).map(row => row.children)
    const columns = widest.current
    // A column whose widest cell holds less now, or is gone, is measured anew. Its cells are held as wide as it was, so
    // they are drawn without that width first.
    let held = false
    holders.current.forEach((holder, index) => {
      if (holder === undefined || (rows.some(cells => cells[index] === holder.cell) && extentOf(holder.cell) >= holder.extent)) return
      holders.current[index] = undefined
      columns[index] = 0
      for (const cells of rows) {
        const cell = cells[index]
        if (cell?.columnWidth === undefined) continue
        held = true
        cell.columnWidth = undefined
        cell.update?.()
      }
    })
    if (held) { shareAgain(); return }
    for (const cells of rows) cells.forEach((cell, index) => {
      const { width } = cell.getBoundingClientRect()
      // A pixel's rounding is no wider content.
      if (width <= Math.max(columns[index] ?? 0, cell.columnWidth ?? 0) + 0.5) return
      columns[index] = width
      holders.current[index] = { cell, extent: extentOf(cell) }
    })
    const total = columns.reduce((sum, width) => sum + width, 0)
    const room = element.parentElement?.getBoundingClientRect().width ?? 0
    const share = total > 0 ? Math.max(1, room / total) : 1
    for (const cells of rows) cells.forEach((cell, index) => {
      const width = (columns[index] ?? 0) * share
      if (width === 0 || Math.abs((cell.columnWidth ?? 0) - width) < 0.1) return
      cell.columnWidth = width
      cell.update?.()
    })
  })
}

/** The choices written inside a select. */
function optionsOf(children: readonly ReactNode[]): Option[] {
  return children.flatMap((child): Option[] => {
    if (!isValidElement<Props>(child)) return []
    const inner = flatten(child.props.children)
    if (tags.get(child.type as never) !== 'option') return optionsOf(inner)
    const label = inner.filter(isText).join('')
    return [{ value: String(child.props['value'] ?? label), label, disabled: child.props['disabled'] === true }]
  })
}

/** A `details` element: its summary, and the rest while it is open. */
function Details({ props }: { props: Props }): ReactNode {
  const asked = props['open'] === true
  const [{ open, last }, set] = useState({ open: asked, last: asked })
  if (asked !== last) set({ open: asked, last: asked })
  const held = useRef<DomElement | null>(null)
  const toggled = useRef(false)
  useImperativeHandle(props.ref, () => held.current, [])
  useLayoutEffect(() => {
    const element = held.current
    if (element === null) return
    element['open'] = open
    element.toggle = () => { toggled.current = true; set(now => ({ ...now, open: !now.open })) }
    if (toggled.current) { toggled.current = false; dispatch(element, new DomEvent('toggle')) }
  }, [open])
  const shown = open ? props.children : keyed(flatten(props.children).filter(child => isValidElement(child) && tags.get(child.type as never) === 'summary'))
  return <HostElement tag="details" props={{ ...props, ref: held, open, children: shown } as Props} />
}

function listMarker(style: Computed, element: DomElement): ReactNode {
  const kind = style.css['list-style-type']
  if (kind === undefined || kind === 'none' || style.flex) return undefined
  const text = kind === 'decimal' ? `${String(itemNumber(element))}.` : kind === 'circle' ? '◦' : kind === 'square' ? '▪' : '•'
  const own = element.node?.pseudo('marker')
  const color = own === undefined ? undefined : compute(own).css['color']
  return <Text style={[style.text, { position: 'absolute', right: '100%', paddingRight: 8 }, color === undefined ? undefined : { color }] as never}>{text}</Text>
}

/** A field of one line centres its text whatever its line height, as a browser's does. */
/**
 * A line as high as CSS makes it, also in a row that is less high: it sticks out of the row on both sides, where a native
 * text would be made as high as the row.
 */
function lineKept(style: Computed, list: readonly ReactNode[]): { readonly minHeight: number } | undefined {
  const { height, minHeight, maxHeight, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth, borderWidth } = style.box
  if (style.text.lineHeight === undefined || height !== undefined || minHeight !== undefined || maxHeight !== undefined || list.every(isBlank)) return undefined
  const around = [paddingTop, paddingBottom, borderTopWidth ?? borderWidth, borderBottomWidth ?? borderWidth]
  return { minHeight: around.reduce<number>((sum, part) => sum + (typeof part === 'number' ? part : 0), style.text.lineHeight) }
}

const ROOMY = { overflow: 'scroll' as const }
const ONE_LINE = { lineHeight: undefined }
// Android's text field reads a colour of nothing as no colour stated and writes in its own; one step of opacity stays unseen.
const CLEAR_INK = { color: '#00000001' }
const CAPITALS: Readonly<Record<string, 'none' | 'sentences' | 'words' | 'characters'>> = { none: 'none', off: 'none', sentences: 'sentences', on: 'sentences', words: 'words', characters: 'characters' }

/**
 * Whether a `position: sticky` box holds the element, which is then in view wherever its scroller stands.
 * @param element - the element asked about.
 * @returns true inside such a box.
 */
function pinned(element: DomElement): boolean {
  for (let at: DomElement | null = element; at !== null; at = at.parentElement) if (at.node !== undefined && compute(at.node).sticky !== undefined) return true
  return false
}

function Field({ element, style, box, props, attach, onLayout, onFocused, multiline }: {
  element: DomElement; style: Computed; box: object; props: Props; attach: (native: unknown) => void
  onLayout: ((event: LayoutChangeEvent) => void) | undefined; onFocused: (focused: boolean) => void; multiline: boolean
}): ReactNode {
  const type = typeof props['type'] === 'string' ? props['type'] : 'text'
  const placeholder = element.node?.pseudo('placeholder')
  const controlled = typeof props['value'] === 'string' || typeof props['value'] === 'number' ? String(props['value']) : undefined
  if (controlled !== undefined) element.fieldValue = controlled
  // Android leaves a field at its cursor, the end of a long text; at rest it shows the start, as the web does.
  const rewind = (): void => { if (Platform.OS === 'android' && !multiline) (element.native as { setSelection?(start: number, end: number): void } | null)?.setSelection?.(0, 0) }
  // The field's own word for it: the page can hold another element as active while the keyboard writes here.
  const writing = useRef(false)
  useLayoutEffect(() => { if (!writing.current) rewind() }, [controlled]) // eslint-disable-line react-hooks/exhaustive-deps -- for each new text
  // As tall as its `rows` where nothing states a height, a one-line field as tall as a line; natively the text would make it.
  const { height, minHeight, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth, borderWidth } = style.box
  const lines = multiline ? Number(props['rows'] ?? 2) : 1
  const natural = [paddingTop, paddingBottom, borderTopWidth ?? borderWidth, borderBottomWidth ?? borderWidth]
    .reduce<number>((sum, part) => sum + (typeof part === 'number' ? part : 0), lines * (style.text.lineHeight ?? (multiline ? style.fontSize * 1.252 : 0)))
  const tall = height !== undefined || style.css['field-sizing'] === 'content' ? undefined
    : multiline ? { height: natural } : minHeight === undefined ? { minHeight: natural } : undefined
  const send = (name: string, fields: Record<string, unknown> = {}): DomEvent => { const event = new DomEvent(name, { bubbles: true, ...fields }); dispatch(element, event); return event }
  return (
    <TextInput
      ref={attach as never}
      {...onLayout === undefined ? {} : { onLayout }}
      disableFullscreenUI
      style={[style.text, multiline ? undefined : ONE_LINE, { textAlignVertical: multiline ? 'top' : 'center', paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0 }, style.text.color === 'transparent' ? CLEAR_INK : undefined, tall, box] as never}
      multiline={multiline}
      {...controlled === undefined ? { defaultValue: typeof props['defaultValue'] === 'string' ? props['defaultValue'] : undefined } : { value: controlled }}
      placeholder={typeof props['placeholder'] === 'string' ? props['placeholder'] : undefined}
      placeholderTextColor={(placeholder === undefined ? '#757575' : compute(placeholder).css['color'])}
      editable={props['disabled'] !== true && props['readOnly'] !== true}
      secureTextEntry={type === 'password'}
      keyboardType={type === 'email' || props['inputMode'] === 'email' ? 'email-address' : type === 'number' || props['inputMode'] === 'numeric' ? 'number-pad' : type === 'tel' ? 'phone-pad' : type === 'url' ? 'url' : 'default'}
      autoCapitalize={multiline || type === 'text' ? CAPITALS[String(props['autoCapitalize'])] ?? 'sentences' : 'none'}
      {...props['autoCorrect'] === undefined ? {} : { autoCorrect: props['autoCorrect'] !== 'off' }}
      {...props['spellCheck'] === undefined ? {} : { spellCheck: props['spellCheck'] !== false }}
      {...typeof props['autoComplete'] === 'string' ? { autoComplete: props['autoComplete'] as never } : {}}
      autoFocus={props['autoFocus'] === true}
      maxLength={typeof props['maxLength'] === 'number' ? props['maxLength'] : undefined}
      accessibilityLabel={typeof props['aria-label'] === 'string' ? props['aria-label'] : undefined}
      underlineColorAndroid="transparent"
      onChangeText={(text) => {
        element.fieldValue = text
        send('input', { data: text })
        send('change')
      }}
      onSelectionChange={(event) => { element.selection = { ...event.nativeEvent.selection }; document.dispatchEvent(new DomEvent('selectionchange')); send('select') }}
      onFocus={() => {
        writing.current = true
        document.activeElement = element
        const asked = element.rangeOnFocus
        element.rangeOnFocus = undefined
        if (asked !== undefined) element.native?.setSelection?.(asked.start, asked.end)
        onFocused(true)
        mark(FOCUS_WITHIN, element)
        if (Platform.OS === 'android' && !pinned(element)) element.scrollIntoView({ block: 'nearest' })
        send('focus')
      }}
      onBlur={() => { writing.current = false; element.rangeOnFocus = undefined; if (document.activeElement === element) document.activeElement = document.body; if (marked.get(FOCUS_WITHIN)?.at(-1) === element) mark(FOCUS_WITHIN, null); onFocused(false); rewind(); send('blur') }}
      onKeyPress={(event) => { send('keydown', { key: event.nativeEvent.key, code: event.nativeEvent.key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: event.nativeEvent.key === 'Enter' ? 13 : 0 }) }}
      onSubmitEditing={() => {
        if (multiline) return
        const form = element.closest('form')
        if (form !== null) dispatch(form, new DomEvent('submit', { bubbles: true }))
      }}
    />
  )
}

/** Box of an image from its file's size: scaled down to its caps, with its proportions kept. */
function fitted(natural: { width: number; height: number; room: number; follows: boolean }, width: unknown, height: unknown, box: Computed['box']): object {
  const ratio = natural.width / Math.max(1, natural.height)
  if (width !== undefined || height !== undefined) return { aspectRatio: ratio }
  const cap = (value: unknown, whole: number): number => typeof value === 'number' ? value : typeof value === 'string' && value.endsWith('%') ? Number.parseFloat(value) * whole / 100 : Infinity
  if (natural.follows) {
    // The room may change while the picture is there, as a column does beside a sidebar: the layout follows it.
    const most = Math.min(natural.width, typeof box.maxWidth === 'number' ? box.maxWidth : Infinity, cap(box.maxHeight, getEnv().height) * ratio)
    return { width: typeof box.maxWidth === 'string' ? box.maxWidth : '100%', aspectRatio: ratio, maxWidth: most, maxHeight: most / ratio }
  }
  const fit = Math.min(natural.width, natural.room, cap(box.maxWidth, natural.room), cap(box.maxHeight, getEnv().height) * ratio)
  return { width: fit, height: fit / ratio, maxWidth: undefined, maxHeight: undefined }
}

const vectors = new Map<string, string>()
/** A vector image written into its address, in the one encoding the native side reads. */
function vector(uri: string): string {
  if (!uri.startsWith('data:') || uri.slice(0, uri.indexOf(',')).endsWith(';base64')) return uri
  let known = vectors.get(uri)
  if (known === undefined) vectors.set(uri, known = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(decodeURIComponent(uri.slice(uri.indexOf(',') + 1)))))}`)
  return known
}

/** A vector file of the server as an address that holds it, with its size. */
interface Served { readonly uri: string; readonly width: number; readonly height: number }
/** Those read so far. */
const served = new Map<string, Served>()

/** A drawing's own size as a browser gives it: the one it states, else its proportions within 300 by 150. */
function drawnSize(text: string): { width: number; height: number } {
  const root = /<svg\b[^>]*>/u.exec(text)?.[0] ?? ''
  const stated = (name: string): number => Number(new RegExp(`\\s${name}=["']([\\d.]+)(?:px)?["']`, 'u').exec(root)?.[1] ?? 0)
  const [, , across = 0, down = 0] = (/\sviewBox=["']([^"']+)["']/u.exec(root)?.[1] ?? '').trim().split(/[\s,]+/u).map(Number)
  const ratio = across > 0 && down > 0 ? across / down : 2
  const width = stated('width')
  const height = stated('height')
  if (width > 0 || height > 0) return { width: width || height * ratio, height: height || width / ratio }
  return { width: Math.min(300, 150 * ratio), height: Math.min(150, 300 / ratio) }
}

/** Read a vector file of the server with the reader's sign-in, which the view that draws vectors does not send. */
function useServed(uri: string | undefined, headers: Record<string, string> | undefined, failed: () => void): Served | undefined {
  const [file, setFile] = useState(uri === undefined ? undefined : served.get(uri))
  useLayoutEffect(() => {
    const known = uri === undefined ? undefined : served.get(uri)
    setFile(known)
    if (uri === undefined || known !== undefined) return
    let current = true
    void fetch(uri, headers === undefined ? {} : { headers }).then(async (response) => {
      if (!response.ok) throw new Error(`The server answered ${String(response.status)}`)
      const text = await response.text()
      if (!/<svg[\s>]/iu.test(text)) throw new Error('The server answered with no drawing')
      const read = { uri: `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(text)))}`, ...drawnSize(text) }
      served.set(uri, read)
      if (current) setFile(read)
    }).catch(() => { if (current) failed() })
    return () => { current = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the headers follow from the address
  }, [uri])
  return file
}

const PLACES: Readonly<Record<string, number>> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 }
/** Which part of a cropped picture stays in sight, as shares of what is cut off; undefined for the middle. */
function placed(position: string | undefined): { readonly x: number; readonly y: number } | undefined {
  if (position === undefined) return undefined
  const [x = 0.5, y = 0.5] = split(position).map(part => PLACES[part] ?? Number.parseFloat(part) / 100)
  return x === 0.5 && y === 0.5 ? undefined : { x, y }
}

/** A picture that fills its box from another place than the middle, which React Native's image cannot do. */
function Placed({ shared, box, place, children }: { shared: object; box: object; place: { readonly x: number; readonly y: number }; children: (style: object, loaded: (width: number, height: number) => void) => ReactNode }): ReactNode {
  const [room, setRoom] = useState<{ readonly width: number; readonly height: number }>()
  const [file, setFile] = useState<{ readonly width: number; readonly height: number }>()
  const { onLayout } = shared as { onLayout?: (event: LayoutChangeEvent) => void }
  let style: object = { width: '100%', height: '100%', opacity: 0 }
  if (room !== undefined && file !== undefined && file.width > 0 && file.height > 0) {
    const scale = Math.max(room.width / file.width, room.height / file.height)
    const [width, height] = [file.width * scale, file.height * scale]
    style = { position: 'absolute', width, height, left: (room.width - width) * place.x, top: (room.height - height) * place.y }
  }
  return (
    <View {...shared} style={[box, { overflow: 'hidden' }]} onLayout={(event) => { onLayout?.(event); const { width, height } = event.nativeEvent.layout; setRoom({ width, height }) }}>
      {children(style, (width, height) => { setFile({ width, height }) })}
    </View>
  )
}

/** The CSS gradient that hides a picture in the colour it lies on, as its mask shows that colour through it. */
function fadeInto(mask: Mask, ground: string): string | undefined {
  const [red, green, blue, alpha] = inkOf(ground) ?? []
  if (alpha !== 1 || mask.size !== undefined || mask.stops.some(stop => stop.points !== 0)) return undefined
  return `linear-gradient(${String(mask.angle)}deg, ${mask.stops.map(stop => `rgba(${String(red)}, ${String(green)}, ${String(blue)}, ${String(1 - stop.alpha)}) ${String(stop.part * 100)}%`).join(', ')})`
}

/**
 * A picture with a mask. On a solid colour the mask looks the same as that colour laid over the picture, which costs
 * nothing: a masked view holds a layer of its own size in graphics memory, and a page of such pictures more than a phone
 * has, which then uploads every picture again with each frame. A mask that has to stay goes while the picture is far.
 */
function MaskedPicture({ element, mask, far, shared, box, children }: { element: DomElement; mask: Mask; far: boolean; shared: object; box: object; children: ReactNode }): ReactNode {
  const around = element.parentElement
  const ground = around?.node === undefined ? undefined : compute(around.node).box.backgroundColor
  const fade = typeof ground === 'string' ? fadeInto(mask, ground) : undefined
  useMask(() => tagOf(element.native), far || fade !== undefined ? undefined : mask)
  return (
    <View {...shared} collapsable={false} style={[box, { overflow: 'hidden' }] as never}>
      {children}
      {far || fade === undefined ? null : <View pointerEvents="none" style={[VEIL, { experimental_backgroundImage: fade }] as never} />}
    </View>
  )
}

/** An inspect build counts renders by tag and first class while `__renders` is set, to find what renders without need. */
function countRender(tag: string, props: Props, again: { current: boolean }): void {
  const counts = (globalThis as { __renders?: Record<string, number> }).__renders
  if (counts === undefined) return
  const name = `${again.current ? 'again' : 'new'} ${tag}.${typeof props['className'] === 'string' ? (props['className'].split(' ')[0] ?? '').replace(/_[0-9a-f]+$/u, '') : ''}`
  again.current = true
  counts[name] = (counts[name] ?? 0) + 1
}

const PICTURE_FILL = { width: '100%', height: '100%' } as const
/** The sizes of the files read for pictures without a stated box: one drawn again has its size, and so its row its height, at once. */
const fileSizes = new Map<string, { readonly width: number; readonly height: number }>()

function Picture({ element, style, box, props, shared }: { element: DomElement; style: Computed; box: object; props: Props; shared: object }): ReactNode {
  const [natural, setNatural] = useState<{ readonly width: number; readonly height: number; readonly room: number; readonly follows: boolean }>()
  // A picture far from the reader holds no bitmap once its file's size is known: its box stays as it is.
  const far = useFar(element)
  const [seen, setSeen] = useState(element.complete === true)
  const hold = useCallback((view: unknown): void => { element.picture = view as NativeHandle | null }, [element])
  const source = typeof props['src'] === 'string' && props['src'] !== '' ? props['src'] : undefined
  const { width: ownWidth, height: ownHeight, aspectRatio } = style.box
  const stated = (name: 'width' | 'height'): number | undefined => { const value = Number(props[name]); return style.box[name] === undefined && value > 0 ? value : undefined }
  const width = ownWidth ?? stated('width')
  const height = ownHeight ?? stated('height')
  // An image without a stated box takes its file's own size, which has to be read before there is a view to load it.
  const unsized = source !== undefined && natural === undefined && (width === undefined || height === undefined) && aspectRatio === undefined
  // An address that carries the picture itself is whole already, and reading through it takes time for each of a long list.
  const carried = source?.startsWith('data:') === true
  const served = source === undefined || carried ? source : addressOf(source)
  // A picture of a workspace that is kept on the phone is read from the phone.
  const uri = served === undefined || carried || typeof window.fileOnPhone !== 'function' ? served : (window.fileOnPhone as (url: string) => string)(served)
  const headers = uri === served && source !== undefined && typeof window.imageHeaders === 'function' ? (window.imageHeaders as (url: string) => Record<string, string>)(source) : undefined
  // A stored copy's address does not say what it holds: one the system cannot draw as a picture is read as a drawing.
  const [unread, setUnread] = useState<string>()
  const ours = uri?.startsWith(`${window.location.origin}/`) === true
  const drawing = uri !== undefined && (carried ? uri.startsWith('data:image/svg+xml') : unread === uri || /\.svg(?:[?#&]|$)/u.test(uri))
  const fromServer = drawing && ours
  const refused = (): void => { if (ours && !drawing && !carried) setUnread(uri); else dispatch(element, new DomEvent('error')) }
  const file = useServed(fromServer ? uri : undefined, headers, () => { dispatch(element, new DomEvent('error')) })
  useLayoutEffect(() => {
    if (!unsized || uri === undefined || style.display === 'none' || (fromServer && file === undefined)) return
    let current = true
    const failed = (): void => { if (current) refused() }
    const take = (size: { readonly width: number; readonly height: number }): void => {
      // The room comes from the nearest box around it that has a width; the cap is a share of that room.
      let holder = element.parentElement
      while (holder !== null && holder.offsetWidth === 0) holder = holder.parentElement
      // A box as wide as its content has no width of its own for a picture to follow.
      const around = holder?.node === undefined || holder !== element.parentElement ? undefined : compute(holder.node)
      const follows = around !== undefined && !around.fits && (!around.flex || around.css['flex-direction']?.startsWith('column') === true)
      setNatural({ width: size.width, height: size.height, room: holder?.offsetWidth ?? getEnv().width, follows })
    }
    const known = file ?? fileSizes.get(uri)
    if (known !== undefined) take(known)
    else void (headers === undefined ? Image.getSize(uri) : Image.getSizeWithHeaders(uri, headers)).then((size) => { fileSizes.set(uri, size); if (current) take(size) }, failed)
    return () => { current = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the headers follow from the address
  }, [unsized, uri, file, element, style.display])
  const arrive = (size: { readonly width: number; readonly height: number }): void => {
    element.naturalWidth = size.width
    element.naturalHeight = size.height
    element.complete = true
    setSeen(true)
    dispatch(element, new DomEvent('load'))
  }
  useLayoutEffect(() => {
    if (file !== undefined) arrive(file)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `arrive` only reads the element
  }, [file, element])
  // A page may hide a picture until it has loaded, and a hidden view loads nothing: it is loaded by its address.
  const hidden = style.display === 'none' && !drawing
  useEffect(() => {
    if (!hidden || uri === undefined) return
    let current = true
    void (headers === undefined ? Image.getSize(uri) : Image.getSizeWithHeaders(uri, headers)).then(
      (size) => { if (current) arrive(size) }, () => { if (current) refused() })
    return () => { current = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the headers follow from the address
  }, [hidden, uri, element])
  if (uri === undefined || hidden) return <View {...shared} style={box} />
  const fit = style.css['object-fit']
  const intrinsic = natural === undefined || (width !== undefined && height !== undefined) || aspectRatio !== undefined ? null : fitted(natural, width, height, style.box)
  // React Native's image has no vectors.
  if (drawing) {
    if (fromServer && file === undefined) return <View {...shared} style={[box, { width, height }] as never} />
    return (
      <Drawing
        {...shared} source={file !== undefined ? { uri: file.uri } : { uri: vector(uri), ...headers === undefined ? {} : { headers } }} style={[box, { width, height }, intrinsic] as never}
        contentFit={fit === 'cover' || fit === 'scale-down' ? fit : fit === 'fill' ? 'fill' : 'contain'}
        onLoad={({ source: loaded }) => {
          if (file === undefined) arrive(loaded)
        }} onError={() => { dispatch(element, new DomEvent('error')) }}
      />
    )
  }
  const place = fit === 'cover' ? placed(style.css['object-position']) : undefined
  const image = (own: object, loaded?: (width: number, height: number) => void): ReactNode => (
    <Image
      {...own}
      source={{ uri, ...headers === undefined ? {} : { headers } }}
      resizeMode={fit === 'contain' || fit === 'scale-down' ? 'contain' : fit === 'cover' ? 'cover' : 'stretch'}
      // Android decodes a served picture at its file's full size unless told to fit the view: a card-sized view of a large
      // picture then costs the time and memory of the whole of it.
      resizeMethod="resize"
      onLoad={(event) => {
        const { width: fileWidth, height: fileHeight } = event.nativeEvent.source
        loaded?.(fileWidth, fileHeight)
        const reported = { width: fileWidth, height: fileHeight }
        // iOS reports the size it decoded the picture at, which follows the view's; the file's own size is asked for,
        // which reads the file again. A picture that covers a box of stated size has the file's proportions either way.
        if (Platform.OS !== 'ios' || (fit === 'cover' && natural === undefined)) arrive(reported)
        else void (headers === undefined ? Image.getSize(uri) : Image.getSizeWithHeaders(uri, headers)).then(arrive, () => { arrive(reported) })
      }}
      onError={refused}
    />
  )
  const sized = [box, { width, height }, intrinsic]
  if (style.mask !== undefined && place === undefined) return (
    <MaskedPicture element={element} mask={style.mask} far={far && seen} shared={shared} box={sized}>
      {far && seen ? null : image({ ref: hold, style: PICTURE_FILL })}
    </MaskedPicture>
  )
  if (far && seen) return <View {...shared} style={sized as never} />
  if (place !== undefined) return <Placed shared={shared} box={sized} place={place}>{(own, loaded) => image({ style: own }, loaded)}</Placed>
  return image({ ...shared, style: sized })
}

// ---- Portals ----

/** Content other parts of the tree render into an element, in arrival order. */
class PortalSlot {
  private entries: readonly { readonly id: number; readonly content: ReactNode }[] = []
  private readonly listeners = new Set<() => void>()
  get hosted(): boolean { return this.listeners.size > 0 }
  readonly read = (): PortalSlot['entries'] => this.entries
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  set(id: number, content: ReactNode): void {
    const known = this.entries.some(entry => entry.id === id)
    this.entries = known ? this.entries.map(entry => entry.id === id ? { id, content } : entry) : [...this.entries, { id, content }]
    expectPortal(this)
    this.publish()
  }
  /** Its host has these entries mounted. */
  landed(entries: PortalSlot['entries']): void { if (entries === this.entries) landPortal(this) }
  delete(id: number): void { this.entries = this.entries.filter(entry => entry.id !== id); this.publish() }
  private publish(): void { for (const listener of [...this.listeners]) listener() }
}
export const bodyPortals = new PortalSlot()
let portalIds = 0

function slotOf(container: DomElement): PortalSlot {
  if (container === document.body || container === document.documentElement || !container.isConnected || container.update === undefined) return bodyPortals
  return (container.portals ??= new PortalSlot()) as PortalSlot
}

function PortalContent({ element }: { element: DomElement }): ReactNode {
  return <PortalEntries slot={element.portals as PortalSlot} />
}

function PortalEntries({ slot }: { slot: PortalSlot }): ReactNode {
  const entries = useSyncExternalStore(slot.subscribe, slot.read)
  useLayoutEffect(() => { slot.landed(entries) }, [slot, entries])
  return entries.map(entry => <Fragment key={entry.id}>{entry.content}</Fragment>)
}

/** Everything portaled to the body, drawn over the application. */
export function BodyPortals(): ReactNode {
  return <PortalEntries slot={bodyPortals} />
}

interface Fiber { readonly tag: number; readonly type: unknown; readonly memoizedProps: { value?: unknown }; readonly return: Fiber | null }

/** Contexts provided above a component, nearest value of each. */
function contextsAbove(component: Component): Map<Context<unknown>, unknown> {
  const found = new Map<Context<unknown>, unknown>()
  for (let fiber = (component as unknown as { _reactInternals: Fiber })._reactInternals.return; fiber !== null; fiber = fiber.return) {
    const type = fiber.type as { $$typeof?: symbol; _context?: Context<unknown> } | null
    if (typeof type !== 'object' || type === null) continue
    const context = type.$$typeof === Symbol.for('react.context') ? type as unknown as Context<unknown> : type.$$typeof === Symbol.for('react.provider') ? type._context : undefined
    if (context !== undefined && !found.has(context)) found.set(context, fiber.memoizedProps.value)
  }
  return found
}

/** Re-reads every context so a portal follows changes made above it. */
function Follow({ contexts, children }: { contexts: readonly Context<unknown>[]; children: (values: readonly unknown[]) => ReactNode }): ReactNode {
  return children(contexts.map(context => use(context)))
}

function Teleport({ container, content }: { container: DomElement; content: ReactNode }): null {
  const id = useRef(0)
  const [slot] = useState(() => slotOf(container))
  useLayoutEffect(() => {
    id.current ||= ++portalIds
    slot.set(id.current, content)
    // An element's first portal: the element draws the place for it.
    if (!slot.hosted && slot !== bodyPortals) container.update?.()
  }, [slot, content, container])
  useLayoutEffect(() => () => { slot.delete(id.current); id.current = 0 }, [slot])
  return null
}

/** Render children inside another element while keeping every React context of the place they were written. */
export class Portal extends Component<{ container: DomElement; children?: ReactNode; keepSurroundings?: boolean }> {
  override render(): ReactNode {
    const { container, children, keepSurroundings } = this.props
    const above = contextsAbove(this)
    const contexts = [...above.keys()]
    return (
      <Follow contexts={contexts}>
        {(values) => {
          let content = children
          contexts.forEach((context, index) => {
            const value = context === SurroundingsContext as unknown && keepSurroundings !== true
              ? container === document.body || container.node === undefined ? bodySurroundings() : surroundings(container, false)
              : values[index]
            content = h(context as never, { value } as never, content)
          })
          return <Teleport container={container} content={content} />
        }}
      </Follow>
    )
  }
}

// ---- Element types ----

const components = new Map<string, (props: Props) => ReactNode>()

/**
 * What an element drew for the same props: React leaves it as it is then. Each word of a reply that is being written is
 * an element, and every piece that arrives writes all of them out again.
 */
function useUnchanged(props: Props, draw: (props: Props) => ReactNode): ReactNode {
  const last = useRef<{ readonly props: Props; readonly drawn: ReactNode }>(undefined)
  if (last.current === undefined || !sameProps(last.current.props, props)) last.current = { props, drawn: draw(props) }
  return last.current.drawn
}
function sameProps(a: Props, b: Props): boolean {
  if (a === b) return true
  let count = 0
  for (const name in a) { if (a[name] !== b[name]) return false; count++ }
  for (const _name in b) count--
  return count === 0
}

/** The component drawing one HTML tag. */
export function elementType(tag: string): (props: Props) => ReactNode {
  let component = components.get(tag)
  if (component === undefined) {
    component = (SVG_TAGS.has(tag)
      ? (props: Props) => props.children
      : tag === 'details' ? (props: Props) => <Details props={props} /> : (props: Props) => useUnchanged(props, given => <HostElement tag={tag} props={given} />))
    Object.defineProperty(component, 'name', { value: tag })
    components.set(tag, component)
    tags.set(component, tag)
  }
  return component
}

export function useStyleVersion(): number { return useSyncExternalStore(subscribeStyles, styleVersion) }

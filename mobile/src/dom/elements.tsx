/**
 * Renders the web client's elements as native views: `div` becomes a View, text a Text, `overflow: auto` a ScrollView,
 * `input` a TextInput and `svg` a native vector, each styled by the cascade in `computed.ts`.
 */

import {
  Children, Component, createContext, Fragment, isValidElement, use, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore,
  createElement as h, type Context, type ReactElement, type ReactNode, type Ref,
} from 'react'
import { Animated as NativeAnimated, Image, Text, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import Animated, { cubicBezier, steps } from 'react-native-reanimated'
import { BlurView } from 'expo-blur'
import { compute, easing, type Computed } from './computed'
import { checkVisibility, dispatch, document, DomElement, DomEvent, trackMounted, window, type NativeHandle } from './document'
import { getEnv, styleVersion, subscribeStyles } from './env'
import { EMPTY, FOCUS, relevantAttributes, StyleNode, type Position } from './sheet'
import { SVG_TAGS, SvgElement } from './svg'
import { tags } from './tags'
import { split } from './values'

easing.cubic = cubicBezier
easing.steps = count => steps(count)

type Props = Record<string, unknown> & { children?: ReactNode; ref?: Ref<unknown> }

/** What an element inherits from the one around it. */
export interface Surroundings {
  readonly node: StyleNode
  readonly element: DomElement
  /** Whether the element sits inside a `Text`, where only text and inline boxes may render. */
  readonly inText: boolean
}

const AnimatedText = Animated.Text
const AnimatedView = Animated.View

let bodyVersion = -1
let bodyNode: StyleNode | undefined
/** The body's style node for the current theme attributes; everything inherits from it. */
export function bodySurroundings(): Surroundings {
  if (bodyNode === undefined || bodyVersion !== styleVersion()) {
    bodyVersion = styleVersion()
    const html = document.documentElement
    const htmlNode = new StyleNode(undefined, 'html', html.className, html.attributes, 0, undefined, { ...html.inlineStyle })
    bodyNode = new StyleNode(htmlNode, 'body', document.body.className, document.body.attributes, 0, undefined, { ...document.body.inlineStyle })
    html.node = htmlNode
    document.body.node = bodyNode
  }
  return { node: bodyNode, element: document.body, inText: false }
}

export const SurroundingsContext = createContext<Surroundings | null>(null)

const inlineStyles = new WeakMap<object, Record<string, string>>()
const UNITLESS = /^(?:opacity|z-index|zoom|flex|flex-grow|flex-shrink|order|font-weight|line-height|scale|orphans|widows|-webkit-line-clamp|fill-opacity|stroke-opacity|--.*)$/u
/** A React style object as CSS declarations. */
function inlineOf(style: unknown, imperative: Record<string, string>): Record<string, string> | undefined {
  let out: Record<string, string> | undefined
  if (typeof style === 'object' && style !== null) {
    out = inlineStyles.get(style)
    if (out === undefined) {
      out = {}
      for (const [name, value] of Object.entries(style)) {
        if (value === undefined || value === null || value === false || value === '') continue
        const property = name.startsWith('--') ? name : name.replaceAll(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`).replace(/^webkit-/u, '-webkit-')
        out[property] = typeof value === 'number' && value !== 0 && !UNITLESS.test(property) ? `${value}px` : String(value)
      }
      inlineStyles.set(style, out)
    }
  }
  for (const _name in imperative) return { ...out, ...imperative }
  return out
}

/** Children without the wrappers React allows around them. */
function flatten(children: ReactNode, out: ReactNode[] = []): ReactNode[] {
  if (Array.isArray(children)) { for (const child of children) flatten(child as ReactNode, out) } else if (isValidElement<{ children?: ReactNode }>(children) && children.type === Fragment) flatten(children.props.children, out)
  else if (children !== null && children !== undefined && typeof children !== 'boolean' && children !== '') out.push(children)
  return out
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

/** Children of a list with a stable key each. */
function keyed(list: readonly ReactNode[]): ReactNode[] {
  return list.map((child, index) => isValidElement(child) ? <Fragment key={child.key ?? `item-${index}`}>{child}</Fragment> : child)
}

function collapse(text: string, css: Computed['css']): string {
  const space = css['white-space']
  return space === 'pre' || space === 'pre-wrap' || space === 'break-spaces' ? text : space === 'pre-line' ? text.replaceAll(/[ \t]+/gu, ' ') : text.replaceAll(/[ \t\r\n]+/gu, ' ')
}

/** Text of a pseudo-element's `content`. */
function contentText(node: StyleNode, element: DomElement): string | undefined {
  const content = compute(node).css['content']
  if (content === undefined || content === 'none' || content === 'normal') return undefined
  const attribute = /^attr\(([\w-]+)\)$/u.exec(content)
  if (attribute !== null) return element.getAttribute(attribute[1] ?? '') ?? ''
  return content.replace(/^(["'])([\s\S]*)\1$/u, '$2').replaceAll(/\\([\da-f]{1,6})\s?/giu, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
}

function PseudoElement({ node, element, inText }: { node: StyleNode; element: DomElement; inText: boolean }): ReactNode {
  const style = compute(node)
  const text = contentText(node, element)
  if (text === undefined || style.display === 'none') return null
  if (inText && style.box.position !== 'absolute' && text !== '') return <Text style={style.text as never}>{text}</Text>
  const Box = style.moving ? AnimatedView : View
  return <Box style={style.box as never} pointerEvents="none">{text === '' ? null : <Text style={style.text as never}>{text}</Text>}</Box>
}

const CONTENT_KEYS = new Set(['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'rowGap', 'columnGap', 'flexDirection', 'alignItems', 'justifyContent', 'flexWrap', 'alignContent'])

/** Split a scrolling box: spacing and arrangement belong to the content that moves inside it. */
const scrollParts = new WeakMap<object, { outer: object; inner: object }>()
function scrollStyles(box: Record<string, unknown>): { outer: object; inner: object } {
  let parts = scrollParts.get(box)
  if (parts === undefined) {
    const outer: Record<string, unknown> = {}
    const inner: Record<string, unknown> = { flexGrow: 1 }
    for (const key in box) (CONTENT_KEYS.has(key) ? inner : outer)[key] = box[key]
    // React Native gives a scroll view `flexGrow: 1`; the web box only grows when its CSS says so.
    outer['flexGrow'] ??= 0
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

const scrollHandlers = new WeakMap<DomElement, unknown>()
/** One handler per scroller: the offset moves on the UI thread, the web's `scroll` event follows in JavaScript. */
function scrollHandler(owner: DomElement, offset: NativeAnimated.Value): unknown {
  let handler = scrollHandlers.get(owner)
  if (handler === undefined) {
    scrollHandlers.set(owner, handler = NativeAnimated.event([{ nativeEvent: { contentOffset: { y: offset } } }], {
      useNativeDriver: true,
      listener: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { contentOffset, contentSize } = event.nativeEvent
        owner.scroll = { x: contentOffset.x, y: contentOffset.y, width: contentSize.width, height: contentSize.height }
        dispatch(owner, new DomEvent('scroll'))
        checkVisibility()
      },
    }))
  }
  return handler
}

/** The element whose box holds this one's; `display: contents` elements between them have none. */
function boxParent(element: DomElement): DomElement {
  let parent = element.parentElement ?? document.body
  while (parent.node !== undefined && compute(parent.node).display === 'contents' && parent.parentElement !== null) parent = parent.parentElement
  return parent
}

/** Style that holds a sticky box at its scroller's edge, driven on the UI thread by the scroll position. */
function useSticky(element: DomElement, sticky: Computed['sticky']): object | undefined {
  const [pin, setPin] = useState<{ readonly key: string; readonly style: object }>()
  const top = sticky?.top
  const bottom = sticky?.bottom
  useLayoutEffect(() => {
    if (top === undefined && bottom === undefined) return
    let scroller = element.parentElement
    while (scroller !== null && scroller.scrollPart === undefined) scroller = scroller.parentElement
    if (scroller === null) return
    const around = scroller
    const measure = (): void => {
      const frame = around.getBoundingClientRect()
      const own = element.getBoundingClientRect()
      const holder = boxParent(element)
      const block = holder === around ? { y: frame.y - around.scroll.y, height: Math.max(around.scroll.height, frame.height) } : holder.getBoundingClientRect()
      if (own.height === 0 || frame.height === 0) return
      const start = own.y - frame.y + around.scroll.y
      const from = block.y - frame.y + around.scroll.y
      const room = top !== undefined ? from + block.height - start - own.height : start - from
      const [input, output] = top !== undefined
        ? [[start - top, start - top + Math.max(room, 1)], [0, Math.max(room, 0)]]
        : [[start + own.height + (bottom ?? 0) - frame.height - Math.max(room, 1), start + own.height + (bottom ?? 0) - frame.height], [-Math.max(room, 0), 0]]
      const key = [...input, ...output].map(Math.round).join()
      setPin(before => before?.key === key ? before : { key, style: { transform: [{ translateY: (around.scrollOffset as NativeAnimated.Value).interpolate({ inputRange: input, outputRange: output, extrapolate: 'clamp' }) }] } })
    }
    const later = (): void => { requestAnimationFrame(measure) }
    measure()
    around.contentListeners.add(later)
    element.layoutListeners.add(later)
    around.layoutListeners.add(later)
    if (around.layoutListeners.size === 1) around.update?.()
    return () => { around.contentListeners.delete(later); element.layoutListeners.delete(later); around.layoutListeners.delete(later) }
  }, [element, top, bottom])
  return top === undefined && bottom === undefined ? undefined : pin?.style
}

const LISTENED = ['onClick', 'onPointerDown', 'onPointerUp', 'onPointerMove', 'onMouseDown', 'onContextMenu', 'onTouchStart', 'onTouchMove', 'onTouchEnd', 'onDoubleClick', 'href'] as const
const ROLES: Readonly<Record<string, string>> = { button: 'button', a: 'link', h1: 'header', h2: 'header', h3: 'header', img: 'image' }

/** Longest transition or animation time in ms, after which the matching end event is due. */
function motionEnd(value: unknown, delays: unknown): number {
  const ms = (text: unknown): number => typeof text !== 'string' ? 0 : Number.parseFloat(text) * (text.endsWith('ms') ? 1 : 1000)
  return Array.isArray(value) ? Math.max(0, ...value.map((entry, index) => ms(entry) + ms((delays as unknown[] | undefined)?.[index]))) : 0
}

function HostElement({ tag, props }: { tag: string; props: Props }): ReactNode {
  const around = use(SurroundingsContext) ?? bodySurroundings()
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  const [element] = useState(() => { const created = new DomElement(tag); created.update = rerender; return created })
  const [position, setPosition] = useState<Position>()
  const [focused, setFocused] = useState(false)
  element.props = props
  element.parentElement = around.element

  const { children, ref } = props
  const className = element.attributes['class'] ?? (typeof props['className'] === 'string' ? props['className'] : '')
  const attributes = relevantAttributes(props)
  for (const name in element.attributes) if (name !== 'class') Object.assign(attributes, relevantAttributes({ [name]: element.attributes[name] }))
  const items = flatten(children)
  const state = (focused ? FOCUS : 0) | (items.length === 0 ? EMPTY : 0)
  const node = around.node.child(tag, className, attributes, state, position, inlineOf(props['style'], element.inlineStyle))
  const style = compute(node)
  element.node = node
  element.computedCss = () => style.css
  element.computedValue = property => property.startsWith('--') ? style.vars[property] : style.css[property]

  useImperativeHandle(ref, () => element, [element])
  useLayoutEffect(() => {
    const parent = around.element
    parent.childElements.add(element)
    const untrack = trackMounted(element)
    return () => { parent.childElements.delete(element); untrack() }
  }, [element, around.element])

  // Sibling rules (`:first-child`, `+`) need the element's place, which only the mounted tree knows.
  const positioned = node.needsPosition() || position !== undefined || style.collapses
  useLayoutEffect(() => {
    if (!positioned) return
    const siblings = around.element.children
    const index = siblings.indexOf(element)
    const previous = siblings[index - 1]?.node
    if (position?.index !== index || position.count !== siblings.length || position.previous !== previous) setPosition({ index, count: siblings.length, previous })
  })

  const [latched] = useState(style.moving)
  const moving = latched && style.moving
  const box = moving ? style.box : still(style)
  const previousBox = useRef(style)
  useLayoutEffect(() => {
    const before = previousBox.current
    previousBox.current = style
    if (before === style) return
    const wants = typeof props['onTransitionEnd'] === 'function' || element.hasListener('transitionend')
    if (!wants) return
    const after = motionEnd(style.box['transitionDuration'], style.box['transitionDelay'])
    const names = (style.box['transitionProperty'] as string[] | undefined) ?? ['all']
    const timer = setTimeout(() => { for (const name of new Set(names)) dispatch(element, new DomEvent('transitionend', { bubbles: true, propertyName: name.replaceAll(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`) })) }, after)
    return () => { clearTimeout(timer) }
  }, [style, element, props])
  const animation = style.css['animation'] ?? style.css['animation-name']
  useLayoutEffect(() => {
    if (animation === undefined || animation === 'none' || animation.includes('infinite')) return
    const timer = setTimeout(() => { dispatch(element, new DomEvent('animationend', { bubbles: true, animationName: split(animation)[0] })) }, motionEnd(style.box['animationDuration'], style.box['animationDelay']))
    return () => { clearTimeout(timer) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one end event per animation, whatever else restyles
  }, [animation, element])

  const [sticks] = useState(style.sticky !== undefined)
  const pinned = useSticky(element, sticks ? style.sticky : undefined)

  const attach = (native: unknown): void => { element.native = native as NativeHandle | null; if (native !== null) owners.set(native as object, element) }
  const onLayout = element.layoutListeners.size === 0 ? undefined : (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    if (width === element.layout.width && height === element.layout.height) return
    element.layout = { width, height }
    for (const listener of [...element.layoutListeners]) listener(width, height)
    checkVisibility()
  }

  if (style.display === 'none' && items.every(isText)) return null
  const listens = LISTENED.some(name => props[name] !== undefined)
  const clickable = props['onClick'] !== undefined || tag === 'button' || (tag === 'a' && props['href'] !== undefined)
  const label = props['aria-label']
  const shared = {
    ref: attach,
    ...onLayout === undefined ? {} : { onLayout },
    ...listens || typeof props['id'] === 'string' || onLayout !== undefined ? { collapsable: false } : {},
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
  if (tag === 'svg') return <SvgElement element={element} style={style} props={props} attach={attach} />
  if (tag === 'input' || tag === 'textarea') return <Field element={element} style={style} box={box} props={props} attach={attach} onLayout={onLayout} onFocused={setFocused} multiline={tag === 'textarea'} />
  if (tag === 'img') return <Picture element={element} style={style} box={box} props={props} shared={shared} />
  if (/^(?:style|script|meta|link|title|template|audio|datalist|option)$/u.test(tag)) return null

  const before = node.pseudo('before')
  const after = node.pseudo('after')
  const inner = (inText: boolean, content: ReactNode): ReactElement => (
    <SurroundingsContext value={surroundings(element, node, inText)}>
      {before === undefined ? null : <PseudoElement node={before} element={element} inText={inText} />}
      {content}
      {after === undefined ? null : <PseudoElement node={after} element={element} inText={inText} />}
      {element.portals === undefined ? null : <PortalContent element={element} />}
    </SurroundingsContext>
  )
  if (style.display === 'contents') return inner(around.inText, children)

  const html = (props['dangerouslySetInnerHTML'] as { __html?: string } | undefined)?.__html
  const content: ReactNode = html === undefined ? children : plainText(html)
  const texts = (value: ReactNode): ReactNode => typeof value === 'string' ? collapse(value, style.css) : Array.isArray(value) ? Children.map(value as ReactNode[], entry => typeof entry === 'string' ? collapse(entry, style.css) : entry) : value

  // Inside a line of text, inline content continues the line and anything else is an inline box.
  if (around.inText && (style.display === 'inline' || style.display === 'inline-block') && !hasBox(style)) {
    const Run = moving ? AnimatedText : Text
    return <Run {...shared} style={[style.text, inlinePaint(style)] as never}>{inner(true, texts(content))}</Run>
  }

  const list = arrange(node, style, html === undefined ? items : [content])
  const dropped = html === undefined && list.length !== items.length
  const strings = list.some(isText)
  const known = strings || style.flex ? undefined : list.map(child => childDisplay(node, child))
  const inlineRun = known !== undefined && known.length > 0 && known.every(child => child !== undefined && child.inline)
  const textRun = !style.flex && (strings || (inlineRun && known.every(child => child?.display === 'inline')))
  const marker = tag === 'li' ? listMarker(style, element, position) : undefined

  let body: ReactElement
  if (strings && !style.flex && list.some(child => isBlock(childDisplay(node, child)))) {
    // Text beside blocks: each stretch of inline content is a line box of its own between them.
    const runs: ReactNode[][] = []
    let open = false
    for (const child of list) {
      const block = isBlock(childDisplay(node, child))
      if (block || !open) runs.push([child])
      else runs.at(-1)?.push(child)
      open = !block
    }
    body = inner(false, runs.map((run, index) => run.some(isText) || !isBlock(childDisplay(node, run[0]))
      ? run.every(isBlank) ? null : <SurroundingsContext key={`run-${index}`} value={surroundings(element, node, true)}><Text selectable={style.selectable} style={style.text as never}>{keyed(run.map((child, at) => typeof child === 'string' ? collapse(at === 0 ? child.trimStart() : child, style.css) : child))}</Text></SurroundingsContext>
      : <Fragment key={`run-${index}`}>{run[0]}</Fragment>))
  } else if (textRun) {
    const Run = moving ? AnimatedText : Text
    const lines = style.lines === undefined ? {} : { numberOfLines: style.lines, ellipsizeMode: 'tail' as const }
    const plain = !around.inText && style.blur === 0 && marker === undefined && !style.scrollX && !style.scrollY && !hasAbsolute(before, after)
    if (plain) return <Run {...shared} {...lines} selectable={style.selectable} style={[style.text, box] as never}>{inner(true, texts(content))}</Run>
    body = <Text {...lines} selectable={style.selectable} style={style.text as never}>{inner(true, texts(content))}</Text>
  } else if (style.flex) {
    const wrapped = strings
      ? list.map((child, index) => isText(child)
        ? <Text key={`text-${index}`} style={[style.text, { flexShrink: 1 }] as never} {...style.lines === undefined ? {} : { numberOfLines: style.lines }}>{collapse(String(child), style.css)}</Text>
        : isValidElement(child) && child.key === null ? <Fragment key={`item-${index}`}>{child}</Fragment> : child)
      : dropped ? keyed(list) : children
    body = inner(false, style.columns === undefined ? wrapped : gridRows(wrapped, style))
  } else body = inner(false, dropped ? keyed(list) : content)

  // Inline boxes in a block sit side by side and wrap, as they do on a line.
  const arranged = inlineRun && !textRun && known.length > 1
    ? [box, { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: style.css['text-align'] === 'center' ? 'center' : 'flex-start' }]
    : tag === 'button' && !style.flex && !textRun ? [box, { alignItems: 'center', justifyContent: 'center' }] : box
  const blurred = style.blur > 0 ? <BlurView intensity={Math.min(100, style.blur * 4)} tint={document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'} style={BLUR_FILL} pointerEvents="none" /> : null

  let view: ReactElement
  if (style.scrollX || style.scrollY) {
    const { outer, inner: innerStyle } = scrollStyles(box as Record<string, unknown>)
    const owner = style.css['scroll-owner'] === 'parent' ? boxParent(element) : element
    owner.scrollPart = element
    const offset = (owner.scrollOffset ??= new NativeAnimated.Value(0)) as NativeAnimated.Value
    view = (
      <NativeAnimated.ScrollView
        {...shared} style={outer} contentContainerStyle={innerStyle} horizontal={style.scrollX && !style.scrollY} nestedScrollEnabled
        showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
        onLayout={(event) => {
          onLayout?.(event)
          element.layout = { width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height }
        }}
        onContentSizeChange={(width, height) => {
          owner.scroll.width = width
          owner.scroll.height = height
          for (const listener of [...owner.contentListeners]) listener()
          checkVisibility()
        }}
        onScroll={scrollHandler(owner, offset) as never}
      >{blurred}{marker}{body}</NativeAnimated.ScrollView>
    )
  } else {
    const Box = sticks ? NativeAnimated.View : latched ? AnimatedView : View
    view = <Box {...shared} style={(pinned === undefined ? arranged : [arranged, pinned]) as never}>{blurred}{marker}{body}</Box>
  }
  return style.fixed ? <Portal container={document.body} keepSurroundings>{view}</Portal> : view
}

const BLUR_FILL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const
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

const held = [new WeakMap<DomElement, Surroundings>(), new WeakMap<DomElement, Surroundings>()] as const
function surroundings(element: DomElement, node: StyleNode, inText: boolean): Surroundings {
  const known = held[inText ? 1 : 0]
  const before = known.get(element)
  if (before !== undefined && before.node === node) return before
  const next = { node, element, inText }
  known.set(element, next)
  return next
}

/** Whether an inline element draws a box a text run cannot: size, padding, radius or border. */
function hasBox(style: Computed): boolean {
  const { box } = style
  return style.display === 'inline-block' && (box.width !== undefined || box.height !== undefined || box.paddingLeft !== undefined || box.borderTopWidth !== undefined)
}
function inlinePaint(style: Computed): object | null { return style.box.backgroundColor === undefined ? null : { backgroundColor: style.box.backgroundColor } }
function hasAbsolute(...nodes: (StyleNode | undefined)[]): boolean { return nodes.some(node => node !== undefined && compute(node).box.position === 'absolute') }
function plainText(html: string): string {
  return html.replaceAll(/<br\s*\/?>/giu, '\n').replaceAll(/<[^>]*>/gu, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', '\'').replaceAll('&nbsp;', '\u00a0').replaceAll('&amp;', '&')
}

function listMarker(style: Computed, element: DomElement, position: Position | undefined): ReactNode {
  const kind = style.css['list-style-type']
  if (kind === undefined || kind === 'none' || style.flex) return undefined
  const start = Number(element.parentElement?.getAttribute('start') ?? 1)
  const text = kind === 'decimal' ? `${(position?.index ?? element.parentElement?.children.indexOf(element) ?? 0) + start}.` : kind === 'circle' ? '◦' : kind === 'square' ? '▪' : '•'
  return <Text style={[style.text, { position: 'absolute', right: '100%', paddingRight: 8 }] as never}>{text}</Text>
}

function Field({ element, style, box, props, attach, onLayout, onFocused, multiline }: {
  element: DomElement; style: Computed; box: object; props: Props; attach: (native: unknown) => void
  onLayout: ((event: LayoutChangeEvent) => void) | undefined; onFocused: (focused: boolean) => void; multiline: boolean
}): ReactNode {
  const type = typeof props['type'] === 'string' ? props['type'] : 'text'
  const placeholder = element.node?.pseudo('placeholder')
  const controlled = typeof props['value'] === 'string' || typeof props['value'] === 'number' ? String(props['value']) : undefined
  if (controlled !== undefined) element.fieldValue = controlled
  if (type === 'checkbox' || type === 'radio' || type === 'range' || type === 'file' || type === 'color' || type === 'hidden') {
    // These draw through their styled siblings; the field itself carries the state and the press.
    return type === 'file' || type === 'hidden' ? null : <View ref={attach as never} collapsable={false} style={box} />
  }
  const send = (name: string, fields: Record<string, unknown> = {}): DomEvent => { const event = new DomEvent(name, { bubbles: true, ...fields }); dispatch(element, event); return event }
  return (
    <TextInput
      ref={attach as never}
      {...onLayout === undefined ? {} : { onLayout }}
      style={[style.text, { textAlignVertical: multiline ? 'top' : 'center', paddingTop: 0, paddingBottom: 0, paddingLeft: 0, paddingRight: 0 }, box] as never}
      multiline={multiline}
      {...controlled === undefined ? { defaultValue: typeof props['defaultValue'] === 'string' ? props['defaultValue'] : undefined } : { value: controlled }}
      placeholder={typeof props['placeholder'] === 'string' ? props['placeholder'] : undefined}
      placeholderTextColor={(placeholder === undefined ? '#757575' : compute(placeholder).css['color'])}
      editable={props['disabled'] !== true && props['readOnly'] !== true}
      secureTextEntry={type === 'password'}
      keyboardType={type === 'email' ? 'email-address' : type === 'number' || props['inputMode'] === 'numeric' ? 'number-pad' : type === 'tel' ? 'phone-pad' : type === 'url' ? 'url' : 'default'}
      autoCapitalize={type === 'text' && !multiline ? 'sentences' : multiline ? 'sentences' : 'none'}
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
      onFocus={() => { document.activeElement = element; onFocused(true); send('focus') }}
      onBlur={() => { if (document.activeElement === element) document.activeElement = document.body; onFocused(false); send('blur') }}
      onKeyPress={(event) => { send('keydown', { key: event.nativeEvent.key, code: event.nativeEvent.key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: event.nativeEvent.key === 'Enter' ? 13 : 0 }) }}
      onSubmitEditing={() => {
        if (multiline) return
        const form = element.closest('form')
        if (form !== null) dispatch(form, new DomEvent('submit', { bubbles: true }))
      }}
    />
  )
}

function Picture({ element, style, box, props, shared }: { element: DomElement; style: Computed; box: object; props: Props; shared: object }): ReactNode {
  const [ratio, setRatio] = useState<number>()
  const source = typeof props['src'] === 'string' ? props['src'] : undefined
  if (source === undefined || source === '') return <View {...shared} style={box} />
  const fit = style.css['object-fit']
  const sized = style.box.width !== undefined && style.box.height !== undefined
  const attribute = (name: string): object => typeof props[name] === 'number' && style.box[name] === undefined ? { [name]: props[name] } : {}
  return (
    <Image
      {...shared}
      source={{ uri: new URL(source, window.location.href).href, ...typeof window.imageHeaders === 'function' ? { headers: (window.imageHeaders as (url: string) => Record<string, string>)(source) } : {} }}
      style={[box, attribute('width'), attribute('height'), !sized && ratio !== undefined && style.box.aspectRatio === undefined ? { aspectRatio: ratio } : null] as never}
      resizeMode={fit === 'contain' || fit === 'scale-down' ? 'contain' : fit === 'cover' ? 'cover' : 'stretch'}
      onLoad={(event) => {
        const { width, height } = event.nativeEvent.source
        element.naturalWidth = width
        element.naturalHeight = height
        element.complete = true
        if (height > 0) setRatio(width / height)
        dispatch(element, new DomEvent('load'))
      }}
      onError={() => { dispatch(element, new DomEvent('error')) }}
    />
  )
}

// ---- Portals ----

/** Content other parts of the tree render into an element, in arrival order. */
class PortalSlot {
  private entries: readonly { readonly id: number; readonly content: ReactNode }[] = []
  private readonly listeners = new Set<() => void>()
  readonly read = (): PortalSlot['entries'] => this.entries
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  set(id: number, content: ReactNode): void {
    const known = this.entries.some(entry => entry.id === id)
    this.entries = known ? this.entries.map(entry => entry.id === id ? { id, content } : entry) : [...this.entries, { id, content }]
    this.publish()
  }
  delete(id: number): void { this.entries = this.entries.filter(entry => entry.id !== id); this.publish() }
  private publish(): void { for (const listener of [...this.listeners]) listener() }
}
export const bodyPortals = new PortalSlot()
let portalIds = 0

function slotOf(container: DomElement): PortalSlot {
  if (container === document.body || container === document.documentElement || !container.isConnected || container.update === undefined) return bodyPortals
  if (container.portals === undefined) { container.portals = new PortalSlot(); container.update() }
  return container.portals as PortalSlot
}

function PortalContent({ element }: { element: DomElement }): ReactNode {
  const slot = element.portals as PortalSlot
  return useSyncExternalStore(slot.subscribe, slot.read).map(entry => <Fragment key={entry.id}>{entry.content}</Fragment>)
}

/** Everything portaled to the body, drawn over the application. */
export function BodyPortals(): ReactNode {
  return useSyncExternalStore(bodyPortals.subscribe, bodyPortals.read).map(entry => <Fragment key={entry.id}>{entry.content}</Fragment>)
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
  useLayoutEffect(() => { id.current ||= ++portalIds; slot.set(id.current, content) }, [slot, content])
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
              ? container === document.body || container.node === undefined ? bodySurroundings() : { node: container.node, element: container, inText: false }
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

/** The component drawing one HTML tag. */
export function elementType(tag: string): (props: Props) => ReactNode {
  let component = components.get(tag)
  if (component === undefined) {
    component = (SVG_TAGS.has(tag)
      ? (props: Props) => props.children
      : (props: Props) => <HostElement tag={tag} props={props} />)
    Object.defineProperty(component, 'name', { value: tag })
    components.set(tag, component)
    tags.set(component, tag)
  }
  return component
}

export function useStyleVersion(): number { return useSyncExternalStore(subscribeStyles, styleVersion) }

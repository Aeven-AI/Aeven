/** Draws the web client's inline SVG with native vectors, following `currentColor` and CSS on the drawing. */

import { isValidElement, createElement as h, Fragment, type ComponentType, type ReactNode } from 'react'
import { View } from 'react-native'
import Animated from 'react-native-reanimated'
import * as Svg from 'react-native-svg'
import { compute, type Computed } from './computed'
import type { DomElement } from './document'
import { relevantAttributes, type StyleNode } from './sheet'
import { inlineOf } from './inline'
import { tags } from './tags'

const DRAWINGS = {
  path: Svg.Path, circle: Svg.Circle, rect: Svg.Rect, line: Svg.Line, polyline: Svg.Polyline, polygon: Svg.Polygon, ellipse: Svg.Ellipse, g: Svg.G,
  defs: Svg.Defs, clipPath: Svg.ClipPath, mask: Svg.Mask, linearGradient: Svg.LinearGradient, radialGradient: Svg.RadialGradient, stop: Svg.Stop, use: Svg.Use, text: Svg.Text, tspan: Svg.TSpan, symbol: Svg.Symbol, marker: Svg.Marker,
} as unknown as Readonly<Record<string, ComponentType<Record<string, unknown>>>>
export const SVG_TAGS: ReadonlySet<string> = new Set([...Object.keys(DRAWINGS), 'title', 'desc', 'filter', 'animate', 'animateTransform', 'feGaussianBlur'])

const PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'stroke-dasharray', 'stroke-dashoffset', 'fill-opacity', 'stroke-opacity'] as const
const camel = (name: string): string => name.replaceAll(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase())

/** SVG attributes with the element's own CSS over them, as in a browser. */
function attributes(props: Record<string, unknown>, style: Computed | undefined, inherited: Computed | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(props)) {
    if (name === 'children' || name === 'className' || name === 'style' || name === 'ref' || name === 'xmlns' || /^(?:on[A-Z]|aria|data-|role|focusable)/u.test(name)) continue
    out[name.includes('-') ? camel(name) : name] = value
  }
  if (style !== undefined) for (const name of PAINT) {
    const value = style.css[name]
    if (value !== undefined && value !== inherited?.css[name]) out[camel(name)] = /^[\d.]+px$/u.test(value) ? Number.parseFloat(value) : value
  }
  return out
}

/** Whether a part drawn since this was last cleared reads a custom property. */
let readsVars = false
const VARS = /var\(/u

function draw(children: ReactNode, node: StyleNode, inherited: Computed, key = ''): ReactNode {
  if (Array.isArray(children)) return children.map((child, index) => <Fragment key={isValidElement(child) && child.key !== null ? child.key : `${key}${index}`}>{draw(child as ReactNode, node, inherited)}</Fragment>)
  if (!isValidElement<Record<string, unknown>>(children)) return null
  if (children.type === Fragment) return draw(children.props['children'] as ReactNode, node, inherited)
  const tag = tags.get(children.type)
  if (tag === undefined) { readsVars = true; return children }
  const Drawing = DRAWINGS[tag]
  if (Drawing === undefined) return null
  const { props } = children
  const child = node.child(tag, typeof props['className'] === 'string' ? props['className'] : '', relevantAttributes(props), 0, undefined, inlineOf(props['style'], {}))
  const style = compute(child)
  readsVars ||= child.rules().properties.some(([, value]) => VARS.test(value)) || VARS.test(child.inlineKey())
  const drawn = h(Drawing, attributes(props, style, inherited), typeof props['children'] === 'string' ? props['children'] : draw(props['children'] as ReactNode, child, style))
  // A marker is a definition wherever it stands; the native drawing draws one that stands outside `defs`.
  return tag === 'marker' ? h(Svg.Defs, null, drawn) : drawn
}

/** One `svg` element in a native view that carries its box, motion and presses. */
export function SvgElement({ element, style, box, moving, props, attach }: { element: DomElement; style: Computed; box: object; moving: boolean; props: Record<string, unknown>; attach: (native: unknown) => void }): ReactNode {
  const node = element.node as StyleNode
  const size = (name: 'width' | 'height'): number | string | undefined => {
    const own = style.box[name]
    if (own !== undefined) return own as number
    const value = props[name]
    if (typeof value !== 'string') return typeof value === 'number' ? value : undefined
    // `auto` states no size.
    return value === '1em' ? style.fontSize : value.endsWith('%') ? value : Number.isNaN(Number.parseFloat(value)) ? undefined : Number.parseFloat(value)
  }
  const [, , boxWidth = 24, boxHeight = 24] = String(props['viewBox'] ?? '0 0 24 24').trim().split(/[\s,]+/u).map(Number)
  const height = size('height')
  // A drawing without any size of its own is as wide as the box around it.
  const width = size('width') ?? (height === undefined && style.box.position !== 'absolute' ? '100%' : undefined)
  const Box = moving ? Animated.View : View
  const shaped = (width === undefined || height === undefined) && boxWidth > 0 && boxHeight > 0
  const frame = { ...box, ...width === undefined ? {} : { width }, ...height === undefined ? {} : { height }, ...shaped ? { aspectRatio: boxWidth / boxHeight } : {} }
  const { width: _width, height: _height, ...rest } = attributes(props, undefined, undefined)
  const paint: Record<string, unknown> = {}
  for (const name of ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'] as const) {
    const value = style.css[name]
    if (value !== undefined) paint[camel(name)] = /^[\d.]+px$/u.test(value) ? Number.parseFloat(value) : value
  }
  readsVars = false
  const parts = draw(props['children'] as ReactNode, node, style)
  element.readsVars = readsVars
  return (
    <Box ref={attach as never} style={frame as never} pointerEvents={style.css['pointer-events'] === 'none' ? 'none' : props['onClick'] === undefined ? 'box-only' : 'auto'} collapsable={false}>
      <Svg.Svg width="100%" height="100%" color={style.css['color'] as never} {...rest} {...paint}>{parts}</Svg.Svg>
    </Box>
  )
}

/** Turns a style node's matched CSS declarations into React Native styles, resolved against the web's own tokens. */

import { canFold, canMove, type Fold, type Frame, type Mask, type Play, type Timing } from '../../modules/motion'
import { curveOf, milliseconds, placeOf as placeAt, type Driven } from './motion'
import { Platform, type TextStyle, type ViewStyle } from 'react-native'
import { getEnv, styleVersion } from './env'
import { borrows, findKeyframes, type CompiledSheet, type Declaration, type RuleSet, type StyleNode } from './sheet'
import { clearStops, CODE_DIGIT, inkOf, length, linearGradient, placed, plainColors, resolveLengths, split, substitute, type Length } from './values'

type Writable<T> = { -readonly [Key in keyof T]: T[Key] }
type Style = Writable<ViewStyle & TextStyle> & Record<string, unknown>
type Longhands = Record<string, string>

/** Everything the element renderer needs to know about one node. */
export interface Computed {
  readonly version: number
  readonly vars: Record<string, string>
  /** Computed CSS longhands by property name, variables substituted. */
  readonly css: Longhands
  readonly fontSize: number
  /** Outer CSS display, `none` and `contents` included. */
  readonly display: string
  /** Whether children are laid out as flex items. */
  readonly flex: boolean
  readonly inline: boolean
  readonly fixed: boolean
  readonly box: Style
  /** Full inherited text style, for the `Text` this element renders. */
  readonly text: Style
  readonly lines: number | undefined
  readonly scrollX: boolean
  readonly scrollY: boolean
  readonly blur: number
  /** The gradient the box is seen through, applied by the GPU. */
  readonly mask: Mask | undefined
  readonly columns: string | undefined
  readonly moving: boolean
  /** How the native side moves, fades and blurs the box; undefined when nothing of it does. */
  readonly driven: Driven | undefined
  /** Which way the box folds, where CSS animates its height and the native side can fold it. */
  readonly fold: Fold | undefined
  /** Milliseconds a changed `z-index` waits before it counts. */
  readonly lag: number
  /** A row item that may shrink natively past the width CSS keeps for its content. */
  readonly yields: boolean
  readonly selectable: boolean
  /** Whether the width comes from the content, so a flexible child has no room to take but its own content's. */
  readonly fits: boolean
  /** Whether the height is known without the content, so a child's percentage height has a reference. */
  readonly definite: boolean
  /** A block whose top margin merges with the margin above it, so it must know its previous sibling. */
  readonly collapses: boolean
  /** Top margin in px that a first child's margin merges with; undefined where margins stay inside. */
  readonly margin: number | undefined
  /** Offsets a `position: sticky` box keeps from its scroller's edges. */
  readonly sticky: { readonly top: number | undefined; readonly bottom: number | undefined } | undefined
}

const INHERITED = ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align',
  'text-transform', 'white-space', 'font-variant-numeric', 'visibility', 'user-select', 'pointer-events', 'fill', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'word-break', 'overflow-wrap', 'list-style-type'] as const

const INLINE_TAGS = new Set(['span', 'a', 'b', 'i', 'em', 'strong', 'code', 'small', 'time', 'kbd', 'mark', 'sub', 'sup', 'u', 's', 'del', 'ins',
  'abbr', 'cite', 'q', 'label', 'br', 'bdi', 'samp', 'var', 'data', 'output'])
const INLINE_BLOCK_TAGS = new Set(['button', 'input', 'select', 'textarea', 'svg', 'img', 'canvas', 'video', 'audio', 'iframe'])

/** The parts of the browser's own stylesheet the web client's CSS relies on. */
const UA: Readonly<Record<string, readonly Declaration[]>> = {
  strong: [['font-weight', '700']], b: [['font-weight', '700']],
  em: [['font-style', 'italic']], i: [['font-style', 'italic']], cite: [['font-style', 'italic']],
  code: [['font-family', 'monospace']], pre: [['font-family', 'monospace'], ['white-space', 'pre'], ['margin', '1em 0']],
  kbd: [['font-family', 'monospace']], samp: [['font-family', 'monospace']],
  small: [['font-size', '0.8333em']],
  h1: [['font-size', '2em'], ['font-weight', '700'], ['margin', '0.67em 0']], h2: [['font-size', '1.5em'], ['font-weight', '700'], ['margin', '0.83em 0']],
  h3: [['font-size', '1.17em'], ['font-weight', '700'], ['margin', '1em 0']], h4: [['font-weight', '700'], ['margin', '1.33em 0']],
  h5: [['font-size', '0.83em'], ['font-weight', '700'], ['margin', '1.67em 0']], h6: [['font-size', '0.67em'], ['font-weight', '700'], ['margin', '2.33em 0']],
  p: [['margin', '1em 0']], ul: [['margin', '1em 0'], ['padding-left', '40px'], ['list-style-type', 'disc']],
  ol: [['margin', '1em 0'], ['padding-left', '40px'], ['list-style-type', 'decimal']], dl: [['margin', '1em 0']], dd: [['margin-left', '40px']],
  blockquote: [['margin', '1em 40px']], figure: [['margin', '1em 40px']], fieldset: [['border', '2px solid gray'], ['padding', '0.35em 0.75em 0.625em']],
  button: [['padding', '1px 6px'], ['text-align', 'center'], ['box-sizing', 'border-box'], ['font-size', '13.333px'], ['line-height', 'normal'], ['letter-spacing', 'normal'], ['white-space', 'normal']],
  input: [['box-sizing', 'border-box'], ['font-size', '13.333px'], ['line-height', 'normal']], textarea: [['font-size', '13.333px'], ['line-height', 'normal']],
  hr: [['border-top', '1px solid gray'], ['margin', '0.5em 0']], th: [['font-weight', '700'], ['text-align', 'center'], ['padding', '1px'], ['flex-shrink', '0']], td: [['padding', '1px'], ['flex-shrink', '0']],
  tr: [['display', 'flex']],
  a: [], u: [['text-decoration', 'underline']], s: [['text-decoration', 'line-through']], del: [['text-decoration', 'line-through']],
  dialog: [['position', 'absolute']],
}

function sides(value: string): [string, string, string, string] {
  const [top = '0', right = top, bottom = top, left = right] = split(value)
  return [top, right, bottom, left]
}

const LINE_STYLES = new Set(['none', 'solid', 'dashed', 'dotted', 'double', 'hidden', 'inset', 'outset'])

/** Expand shorthands into longhands, in cascade order. */
function expand(out: Longhands, property: string, value: string): void {
  const each = (prefix: string, suffix: string): void => {
    const [top, right, bottom, left] = sides(value)
    out[`${prefix}top${suffix}`] = top
    out[`${prefix}right${suffix}`] = right
    out[`${prefix}bottom${suffix}`] = bottom
    out[`${prefix}left${suffix}`] = left
  }
  const border = (names: readonly string[]): void => {
    let width = 'medium'
    let line = 'none'
    let color = 'currentcolor'
    for (const part of split(value)) {
      if (LINE_STYLES.has(part)) line = part
      else if (/^(?:[\d.+-]|calc|min|max|thin|medium|thick)/u.test(part)) width = part
      else color = part
    }
    for (const side of names) {
      out[`border-${side}-width`] = width
      out[`border-${side}-style`] = line
      out[`border-${side}-color`] = color
    }
  }
  const pair = (a: string, b: string): void => {
    const [first = '0', second = first] = split(value)
    out[a] = first
    out[b] = second
  }
  switch (property) {
    case 'transition':
      for (const part of ['property', 'duration', 'delay', 'timing-function']) delete out[`transition-${part}`]
      out[property] = value
      return
    case 'margin': each('margin-', ''); return
    case 'padding': each('padding-', ''); return
    case 'scroll-padding': each('scroll-padding-', ''); return
    case 'scroll-padding-inline': pair('scroll-padding-left', 'scroll-padding-right'); return
    case 'inset': each('', ''); return
    case 'border-width': each('border-', '-width'); return
    case 'border-style': each('border-', '-style'); return
    case 'border-color': each('border-', '-color'); return
    case 'border': border(['top', 'right', 'bottom', 'left']); return
    case 'border-top': case 'border-right': case 'border-bottom': case 'border-left': border([property.slice(7)]); return
    case 'border-block-start': border(['top']); return
    case 'border-block-end': border(['bottom']); return
    case 'border-inline-start': border(['left']); return
    case 'border-inline-end': border(['right']); return
    case 'border-block': border(['top', 'bottom']); return
    case 'border-inline': border(['left', 'right']); return
    case 'border-radius': {
      const [across, down] = value.split('/')
      const [a, b, c, d] = sides(across ?? value)
      out['radius-down'] = down?.trim() ?? ''
      out['border-top-left-radius'] = a; out['border-top-right-radius'] = b
      out['border-bottom-right-radius'] = c; out['border-bottom-left-radius'] = d
      return
    }
    case 'margin-block': pair('margin-top', 'margin-bottom'); return
    case 'margin-inline': pair('margin-left', 'margin-right'); return
    case 'padding-block': pair('padding-top', 'padding-bottom'); return
    case 'padding-inline': pair('padding-left', 'padding-right'); return
    case 'inset-block': pair('top', 'bottom'); return
    case 'inset-inline': pair('left', 'right'); return
    case 'margin-block-start': out['margin-top'] = value; return
    case 'margin-block-end': out['margin-bottom'] = value; return
    case 'margin-inline-start': out['margin-left'] = value; return
    case 'margin-inline-end': out['margin-right'] = value; return
    case 'padding-block-start': out['padding-top'] = value; return
    case 'padding-block-end': out['padding-bottom'] = value; return
    case 'padding-inline-start': out['padding-left'] = value; return
    case 'padding-inline-end': out['padding-right'] = value; return
    case 'inset-block-start': out['top'] = value; return
    case 'inset-block-end': out['bottom'] = value; return
    case 'inset-inline-start': out['left'] = value; return
    case 'inset-inline-end': out['right'] = value; return
    case 'inline-size': out['width'] = value; return
    case 'block-size': out['height'] = value; return
    case 'gap': case 'grid-gap': pair('row-gap', 'column-gap'); return
    case 'overflow': pair('overflow-x', 'overflow-y'); return
    case 'place-items': pair('align-items', 'justify-items'); return
    case 'place-content': pair('align-content', 'justify-content'); return
    case 'place-self': pair('align-self', 'justify-self'); return
    case 'flex-flow':
      for (const part of split(value)) out[part.includes('wrap') ? 'flex-wrap' : 'flex-direction'] = part
      return
    case 'flex': {
      if (value === 'none') { out['flex-grow'] = '0'; out['flex-shrink'] = '0'; out['flex-basis'] = 'auto'; return }
      if (value === 'auto') { out['flex-grow'] = '1'; out['flex-shrink'] = '1'; out['flex-basis'] = 'auto'; return }
      if (value === 'initial') { out['flex-grow'] = '0'; out['flex-shrink'] = '1'; out['flex-basis'] = 'auto'; return }
      const numbers: string[] = []
      let basis: string | undefined
      for (const part of split(value)) /^[\d.]+$/u.test(part) && numbers.length < 2 ? numbers.push(part) : basis = part
      out['flex-grow'] = numbers[0] ?? '1'
      out['flex-shrink'] = numbers[1] ?? '1'
      out['flex-basis'] = basis ?? '0%'
      return
    }
    case 'font': {
      if (value === 'inherit') { for (const name of ['font-style', 'font-weight', 'font-size', 'line-height', 'font-family']) out[name] = 'inherit'; return }
      const parts = split(value)
      const at = parts.findIndex(part => /^(?:[\d.]+(?:px|rem|em|%)|calc\(|max\(|min\(|clamp\()/u.test(part))
      if (at === -1) return
      out['font-style'] = 'normal'; out['font-weight'] = '400'; out['line-height'] = 'normal'
      for (const part of parts.slice(0, at)) {
        if (part === 'italic') out['font-style'] = 'italic'
        else if (/^(?:\d+|bold|normal)$/u.test(part) && part !== 'normal') out['font-weight'] = part
      }
      // `size/line-height` may also be written with spaces around the slash.
      const rest = parts.slice(at).join(' ').replace(/\s*\/\s*/u, '/')
      const [head = '', ...family] = split(rest)
      const [size = head, line] = split(head, '/')
      out['font-size'] = size
      if (line !== undefined) out['line-height'] = line
      if (family.length > 0) out['font-family'] = family.join(' ')
      return
    }
    case 'background': {
      out['background-image'] = 'none'
      out['background-color'] = 'transparent'
      const layers = split(value, ',')
      const images = layers.map(layer => split(layer).find(part => /gradient\(|^url\(/u.test(part))).filter(part => part !== undefined)
      if (images.length > 0) out['background-image'] = images.join(', ')
      const color = split(layers.at(-1) ?? '').find(part => /^(?:#|rgba?\(|hsla?\(|currentcolor|inherit|transparent|white|black|[a-z]+$)/iu.test(part)
        && !/^(?:no-repeat|repeat|center|top|bottom|left|right|cover|contain|none|fixed|local|border-box|padding-box|content-box|text)$/u.test(part))
      if (color !== undefined) out['background-color'] = color
      for (const name of ['background-position', 'background-size', 'background-repeat', 'background-clip']) delete out[name]
      const words = split(layers[0] ?? '')
      const slash = words.indexOf('/')
      const isPlace = (word: string | undefined): word is string => word !== undefined && /^(?:-?[\d.]|calc\(|left$|right$|top$|bottom$|center$)/u.test(word)
      const place = words.slice(0, slash < 0 ? undefined : slash).filter(isPlace)
      if (place.length > 0) out['background-position'] = place.join(' ')
      if (slash >= 0) out['background-size'] = words.slice(slash + 1, slash + 3).filter(word => isPlace(word) || word === 'auto' || word === 'cover' || word === 'contain').join(' ')
      const repeat = words.find(word => /^(?:no-)?repeat(?:-[xy])?$/u.test(word))
      if (repeat !== undefined) out['background-repeat'] = repeat
      return
    }
    case 'list-style': out['list-style-type'] = split(value)[0] ?? 'none'; return
    case 'text-decoration': case 'text-decoration-line': out['text-decoration'] = value; return
    case '-webkit-user-select': out['user-select'] = value; return
    case '-webkit-backdrop-filter': out['backdrop-filter'] = value; return
    case '-webkit-mask-image': case '-webkit-mask-size': case '-webkit-mask-position': out[property.slice(8)] = value; return
    case '-webkit-background-clip': out['background-clip'] = value; return
    case 'word-wrap': out['overflow-wrap'] = value; return
    default: out[property] = value
  }
}

/** CSS timing functions in the form Reanimated takes; bound by `motion.ts` so this module stays free of native imports. */
export const easing: { cubic?: (x1: number, y1: number, x2: number, y2: number) => unknown; steps?: (count: number) => unknown; points?: (points: readonly number[]) => unknown } = {}

function timing(value: string): unknown {
  const curve = curveOf(value)
  const { bezier, points, steps } = curve ?? {}
  if (bezier !== undefined) return easing.cubic?.(bezier[0] ?? 0, bezier[1] ?? 0, bezier[2] ?? 1, bezier[3] ?? 1) ?? 'ease'
  if (points !== undefined) return easing.points?.(points) ?? 'ease'
  if (steps !== undefined) return easing.steps?.(steps) ?? 'linear'
  return 'linear'
}

/** What Reanimated transitions; transform, opacity and blur belong to the motion module. */
const TRANSITIONABLE: Readonly<Record<string, readonly string[]>> = {
  background: ['backgroundColor'], 'background-color': ['backgroundColor'], color: ['color'],
  width: ['width'], height: ['height'], 'max-height': ['maxHeight'], 'max-width': ['maxWidth'],
  'min-width': ['minWidth'], left: ['left'], right: ['right'], top: ['top'], bottom: ['bottom'], 'border-color': ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'],
  'border-radius': ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius'], 'box-shadow': ['boxShadow'],
  padding: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'], 'padding-left': ['paddingLeft'], 'padding-right': ['paddingRight'], 'padding-top': ['paddingTop'],
  'padding-bottom': ['paddingBottom'], margin: ['marginTop', 'marginRight', 'marginBottom', 'marginLeft'], 'margin-left': ['marginLeft'], 'margin-right': ['marginRight'],
  'margin-top': ['marginTop'], 'margin-bottom': ['marginBottom'], gap: ['rowGap', 'columnGap'], 'flex-basis': ['flexBasis'],
  all: ['backgroundColor', 'width', 'height'],
}

interface TransitionRow { readonly property: string; readonly duration: string; readonly delay: string; readonly curve: string }
/**
 * The transitions a style states.
 * @param css - its longhands.
 * @returns one row per transitioned property.
 */
export function transitionRows(css: Longhands): readonly TransitionRow[] {
  const text = css['transition']
  // Most styles state none.
  if ((text === undefined || text === 'none' || text === 'inherit') && css['transition-property'] === undefined) return []
  const stated = text === undefined || text === 'none' || text === 'inherit' ? [] : split(text, ',').map((row) => {
    const parts = split(row)
    const times = parts.filter(part => /^(?:[\d.]+m?s$|calc\()/u.test(part))
    const curve = parts.find(part => /^(?:cubic|steps|ease|linear)/u.test(part))
    return { property: parts.find(part => part !== curve && !times.includes(part)) ?? 'all', duration: times[0] ?? '0s', delay: times[1] ?? '0s', curve: curve ?? 'ease' }
  })
  // Only a longhand stated after the shorthand is still here, so it holds.
  const [names, durations, delays, curves] = ['property', 'duration', 'delay', 'timing-function'].map(part => split(css[`transition-${part}`] ?? '', ','))
  const at = (list: readonly string[] | undefined, index: number): string | undefined => list === undefined || list.length === 0 ? undefined : list[index % list.length]
  return (names !== undefined && names.length > 0 ? names : stated.map(row => row.property)).map((property, index) => {
    const row = stated.length === 0 ? undefined : stated[index % stated.length]
    return {
      property, duration: at(durations, index) ?? row?.duration ?? '0s', delay: at(delays, index) ?? row?.delay ?? '0s', curve: at(curves, index) ?? row?.curve ?? 'ease',
    }
  })
}

/** The transitions of transform, opacity and blur, with the animations of the first two. */
function drive(css: Longhands, plays: readonly Play[]): Driven | undefined {
  const rows = transitionRows(css)
  const timed = (...properties: string[]): Timing | undefined => {
    const row = rows.findLast(entry => entry.property === 'all' || properties.includes(entry.property))
    if (row === undefined || (milliseconds(row.duration) === 0 && milliseconds(row.delay) === 0)) return undefined
    const curve = curveOf(row.curve)
    return { ms: milliseconds(row.duration), delayMs: milliseconds(row.delay), ...curve === undefined ? {} : { curve } }
  }
  const placing = timed('transform', 'translate', 'scale', 'rotate')
  const faded = timed('opacity')
  // `visibility` holds its old value until its transition ends when it hides, and changes at once when it shows.
  const hiding = css['visibility'] === 'hidden' ? timed('visibility') : undefined
  const fading = faded ?? (hiding === undefined ? undefined : { ms: 0, delayMs: hiding.ms + hiding.delayMs })
  const softening = timed('filter')
  const hazing = timed('backdrop-filter')
  if (placing === undefined && fading === undefined && softening === undefined && hazing === undefined && plays.length === 0) return undefined
  return {
    ...placing === undefined ? {} : { placing }, ...fading === undefined ? {} : { fading }, ...softening === undefined ? {} : { softening }, ...hazing === undefined ? {} : { hazing },
    ...plays.length === 0 ? {} : { plays }, key: plays.length === 0 ? '' : JSON.stringify(plays),
  }
}

function transitions(css: Longhands, box: Style): boolean {
  const names: string[] = []
  const durations: string[] = []
  const delays: string[] = []
  const curves: unknown[] = []
  for (const row of transitionRows(css)) {
    if (Number.parseFloat(row.duration) === 0) continue
    for (const name of TRANSITIONABLE[row.property] ?? []) {
      names.push(name)
      durations.push(row.duration)
      delays.push(row.delay)
      curves.push(timing(row.curve))
    }
  }
  if (names.length === 0) return false
  Object.assign(box, { transitionProperty: names, transitionDuration: durations, transitionDelay: delays, transitionTimingFunction: curves })
  return true
}

function animations(css: Longhands, box: Style, scope: CompiledSheet | undefined, vars: Record<string, string>, context: { em: number }, color: string, plays: Play[], folds: Fold[]): boolean {
  const frames: unknown[] = []
  const parts: Record<'duration' | 'delay' | 'iteration' | 'direction' | 'fill' | 'curve', unknown[]> = { duration: [], delay: [], iteration: [], direction: [], fill: [], curve: [] }
  const text = css['animation'] ?? css['animation-name']
  if (text === undefined || text === 'none') return false
  for (const row of split(text, ',')) {
    let name: string | undefined
    const times: string[] = []
    let iteration: number | 'infinite' = 1
    let direction = 'normal'
    let fill = 'none'
    let curve = 'ease'
    for (const part of split(row)) {
      if (/^[\d.]+m?s$/u.test(part)) times.push(part)
      else if (part === 'infinite') iteration = 'infinite'
      else if (/^[\d.]+$/u.test(part)) iteration = Number(part)
      else if (/^(?:normal|reverse|alternate|alternate-reverse)$/u.test(part)) direction = part
      else if (/^(?:none|forwards|backwards|both)$/u.test(part)) fill = part
      else if (/^(?:ease|linear|cubic-bezier|steps|ease-in|ease-out|ease-in-out)\b/u.test(part)) curve = part
      else if (part !== 'running' && part !== 'paused') name = part
    }
    const found = name === undefined ? undefined : findKeyframes(scope, name)
    if (found === undefined) continue
    iteration = css['animation-iteration-count'] === undefined ? iteration : css['animation-iteration-count'] === 'infinite' ? 'infinite' : Number(css['animation-iteration-count'])
    direction = css['animation-direction'] ?? direction
    fill = css['animation-fill-mode'] ?? fill
    curve = css['animation-timing-function'] ?? curve
    const duration = css['animation-duration'] ?? times[0] ?? '0s'
    const delay = css['animation-delay'] ?? times[1] ?? '0s'
    if (canFold && css['folds'] !== undefined && Object.values(found.frames).every(declarations => declarations.every(([property]) => property === 'height' || property === 'overflow'))) {
      const shape = curveOf(curve)
      const start = (found.frames['from'] ?? found.frames['0%'])?.find(([property]) => property === 'height')?.[1]
      folds.push({ open: start === '0', timing: { ms: milliseconds(duration), delayMs: milliseconds(delay), ...shape === undefined ? {} : { curve: shape } } })
      continue
    }
    const native: Record<string, Style> = {}
    const moved: Frame[] = []
    for (const [key, declarations] of Object.entries(found.frames)) {
      const longhands: Longhands = {}
      for (const [property, value] of declarations) {
        const resolved = substitute(value, vars)
        if (resolved !== undefined) expand(longhands, property, plainColors(resolved))
      }
      const style: Style = {}
      if (canMove) {
        const { opacity } = longhands
        const names = TRANSFORMS.filter(property => longhands[property] !== undefined)
        // What the frame leaves out of `translate`, `scale`, `rotate` and `transform` stays as the box states it.
        const place = names.length === 0 ? undefined : placeAt(transforms({ ...Object.fromEntries(TRANSFORMS.map(property => [property, css[property]])), ...Object.fromEntries(names.map(property => [property, longhands[property]])) } as Longhands, context))
        const ink = opacity === undefined ? undefined : length(opacity, context)
        if (place !== undefined || ink !== undefined) for (const at of key.split(',').map(frameAt)) moved.push({ at, ...place === undefined ? {} : { place }, ...ink === undefined ? {} : { opacity: ink.pct !== 0 ? ink.pct / 100 : ink.px } })
        for (const property of [...TRANSFORMS, 'opacity']) delete longhands[property]
      }
      paint(longhands, style, context, color)
      size(longhands, style, context)
      native[key] = style
    }
    if (moved.length > 0) {
      const rest = { place: placeAt((box.transform ?? []) as Record<string, unknown>[]), opacity: typeof box.opacity === 'number' ? box.opacity : 1 }
      for (const property of ['place', 'opacity'] as const) {
        if (rest[property] === undefined || !moved.some(frame => frame[property] !== undefined)) continue
        for (const at of [0, 1]) if (!moved.some(frame => frame.at === at && frame[property] !== undefined)) moved.push({ at, [property]: rest[property] })
      }
      const shape = curveOf(curve)
      plays.push({
        frames: moved.sort((a, b) => a.at - b.at), timing: { ms: milliseconds(duration), delayMs: milliseconds(delay), ...shape === undefined ? {} : { curve: shape } },
        count: iteration === 'infinite' ? -1 : iteration, alternate: direction.startsWith('alternate'), reverse: direction.endsWith('reverse'),
        before: fill === 'backwards' || fill === 'both', after: fill === 'forwards' || fill === 'both',
      })
    }
    // Properties drawn by other means, such as a mask's place, leave nothing to animate here.
    if (Object.values(native).every(style => Object.keys(style).length === 0)) continue
    // Reanimated interpolates between stated ends; CSS takes a missing end from the element itself.
    const start = native['from'] ?? native['0%']
    const end = native['to'] ?? native['100%']
    const rest = (other: Style | undefined): Style => Object.fromEntries(Object.keys(other ?? {}).map(property => [property, restValue(property, box, other)]))
    if (start === undefined) native['from'] = rest(end)
    if (end === undefined) native['to'] = rest(start)
    frames.push(native)
    parts.duration.push(duration)
    parts.delay.push(delay)
    parts.iteration.push(iteration)
    parts.direction.push(direction)
    parts.fill.push(fill)
    parts.curve.push(timing(curve))
  }
  if (frames.length === 0) return false
  Object.assign(box, {
    animationName: frames, animationDuration: parts.duration, animationDelay: parts.delay, animationIterationCount: parts.iteration,
    animationDirection: parts.direction, animationFillMode: parts.fill, animationTimingFunction: parts.curve,
  })
  return true
}

const TRANSFORMS = ['translate', 'rotate', 'scale', 'transform'] as const
const frameAt = (key: string): number => { const name = key.trim(); return name === 'from' ? 0 : name === 'to' ? 1 : Number.parseFloat(name) / 100 }

/** `mask-image` with one linear gradient, and the endless movement of its `mask-position`. */
function maskOf(css: Longhands, scope: CompiledSheet | undefined, vars: Record<string, string>, context: { em: number }): Mask | undefined {
  const image = css['mask-image']
  if (image === undefined || image === 'none') return undefined
  const gradient = linearGradient(image, context)
  if (gradient === undefined) return undefined
  const stops = placed(gradient.stops).map(({ color, at }) => ({ alpha: inkOf(color)?.[3] ?? 1, part: at.pct / 100, points: at.px }))
  const size = length(split(css['mask-size'] ?? '100%')[0] ?? '100%', context)
  if (size === undefined || size.pct === 0 || size.pct === 100) return { angle: gradient.angle, stops }
  const placeOf = (value: string | undefined): number => (length(split(value ?? '0%')[0] ?? '0%', context)?.pct ?? 0) / 100
  const from = placeOf(css['mask-position'])
  const still = { angle: gradient.angle, stops, size: size.pct / 100, from, to: from }
  const words = split(css['animation'] ?? '')
  const frames = words.map(word => findKeyframes(scope, word)).find(found => found !== undefined)?.frames
  const moved = frames === undefined ? undefined : Object.entries(frames).map(([key, declarations]) => ({ at: key === 'to' ? 1 : key === 'from' ? 0 : Number.parseFloat(key) / 100, value: declarations.find(([property]) => property === 'mask-position')?.[1] }))
    .filter(frame => frame.value !== undefined && frame.at > 0).sort((a, b) => a.at - b.at)[0]
  const time = words.find(word => /^[\d.]+m?s$/u.test(word))
  if (moved === undefined || time === undefined) return still
  const curve = curveOf(words.find(word => /^(?:ease|cubic-bezier|steps|linear)/u.test(word)) ?? 'ease')
  return { ...still, to: placeOf(substitute(moved.value ?? '0%', vars)), sweepMs: milliseconds(time), until: moved.at, ...curve === undefined ? {} : { curve } }
}

function restValue(property: string, box: Style, other: Style | undefined): unknown {
  if (box[property] !== undefined) return box[property]
  if (property === 'opacity') return 1
  if (property === 'transform') {
    return ((other?.transform ?? []) as Record<string, unknown>[]).map((step) => {
      const [name = 'rotate'] = Object.keys(step)
      return { [name]: name.startsWith('scale') ? 1 : name.startsWith('rotate') ? '0deg' : 0 }
    })
  }
  return 0
}

/** A factor of `scale`, written as a number or a percentage; one that cannot be read scales nothing. */
function factor(text: string | undefined, context: { em: number }): number {
  const value = text === undefined ? undefined : length(text, context)
  return value === undefined ? 1 : value.pct !== 0 ? value.pct / 100 : value.px
}

function native(value: Length): number | `${number}%` { return value.pct !== 0 ? `${value.pct}%` : value.px }

function transforms(css: Longhands, context: { em: number }): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const move = (axis: 'translateX' | 'translateY', text: string | undefined): void => {
    const value = text === undefined ? undefined : length(text, context)
    if (value === undefined) return
    if (value.pct !== 0 || value.px === 0) out.push({ [axis]: value.pct === 0 ? 0 : `${value.pct}%` })
    if (value.px !== 0) out.push({ [axis]: value.px })
  }
  const { translate, rotate, scale, transform } = css
  if (translate !== undefined && translate !== 'none') { const [x, y] = split(translate); move('translateX', x); move('translateY', y) }
  if (rotate !== undefined && rotate !== 'none') out.push({ rotate })
  if (scale !== undefined && scale !== 'none') out.push({ scale: factor(split(scale)[0], context) })
  if (transform !== undefined && transform !== 'none') {
    for (const [, name = '', raw = ''] of transform.matchAll(/([a-zA-Z0-9]+)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/gu)) {
      const args = split(raw, ',')
      switch (name) {
        case 'translate': case 'translate3d': move('translateX', args[0]); move('translateY', args[1]); break
        case 'translateX': move('translateX', args[0]); break
        case 'translateY': move('translateY', args[0]); break
        case 'scale': case 'scale3d': if (args[1] === undefined) out.push({ scale: factor(args[0], context) }); else out.push({ scaleX: factor(args[0], context) }, { scaleY: factor(args[1], context) }); break
        case 'scaleX': out.push({ scaleX: factor(args[0], context) }); break
        case 'scaleY': out.push({ scaleY: factor(args[0], context) }); break
        case 'rotate': case 'rotateZ': out.push({ rotate: args[0] === '0' ? '0deg' : args[0] }); break
        case 'rotateX': out.push({ rotateX: args[0] }); break
        case 'rotateY': out.push({ rotateY: args[0] }); break
        case 'skewX': out.push({ skewX: args[0] }); break
        case 'skewY': out.push({ skewY: args[0] }); break
        default: break
      }
    }
  }
  return out
}

const BOX_SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const
const CORNERS = [['TopLeft', 'border-top-left-radius'], ['TopRight', 'border-top-right-radius'], ['BottomRight', 'border-bottom-right-radius'], ['BottomLeft', 'border-bottom-left-radius']] as const

/** Colours, borders, shadows, transform and opacity. */
function paint(css: Longhands, box: Style, context: { em: number }, color: string): void {
  const ink = (value: string): string => value.replaceAll(/currentcolor/giu, color)
  if (css['opacity'] !== undefined) { const value = length(css['opacity'], context); if (value !== undefined) box.opacity = value.pct !== 0 ? value.pct / 100 : value.px }
  const background = css['background-color']
  if (background !== undefined && background !== 'transparent' && background !== 'none' && background !== 'inherit' && background !== 'initial') box.backgroundColor = ink(background)
  else if (background === 'transparent') box.backgroundColor = 'transparent'
  const image = css['background-image']
  if (image?.includes('gradient(') === true && !image.includes('conic-')) {
    box['experimental_backgroundImage'] = clearStops(ink(resolveLengths(image, context)))
    for (const [from, to] of [['background-size', 'experimental_backgroundSize'], ['background-position', 'experimental_backgroundPosition'], ['background-repeat', 'experimental_backgroundRepeat']] as const) {
      const value = css[from]
      if (value !== undefined && value !== 'initial') box[to] = resolveLengths(value, context)
    }
  }
  for (const side of BOX_SIDES) {
    const name = side.toLowerCase()
    const line = css[`border-${name}-style`]
    if (line === undefined || line === 'none' || line === 'hidden') continue
    const width = length(css[`border-${name}-width`] ?? '3px', context)?.px ?? 3
    if (width === 0) continue
    box[`border${side}Width`] = width
    box[`border${side}Color`] = ink(css[`border-${name}-color`] ?? color)
    if (line === 'dashed' || line === 'dotted') box.borderStyle = line
  }
  const { height } = box
  for (const [corner, property] of CORNERS) {
    const value = css[property]
    const radius = value === undefined ? undefined : length(value, context)
    // `17.4% / 8.24%` is one round corner on a box of known height; natively one share counts for both directions.
    const down = css['radius-down'] === undefined || css['radius-down'] === '' ? undefined : length(css['radius-down'], context)
    if (typeof height === 'number' && down !== undefined) box[`border${corner}Radius`] = down.px + down.pct * height / 100
    else if (radius !== undefined && (radius.px !== 0 || radius.pct !== 0)) box[`border${corner}Radius`] = native(radius)
  }
  const shadow = css['box-shadow']
  if (shadow !== undefined && shadow !== 'none' && shadow !== 'inherit') box.boxShadow = ink(resolveLengths(shadow, context))
  // A shadow with no opacity draws nothing, but the filter around it would still flatten the box on Android.
  const filter = css['filter']?.replaceAll(/drop-shadow\([^()]*(?:transparent|rgba\([^()]*,\s*0\))[^()]*\)/gu, '').trim()
  if (filter !== undefined && filter !== '' && filter !== 'none') box.filter = ink(resolveLengths(filter, context)) as never
  const steps = transforms(css, context)
  if (steps.length > 0) box.transform = steps as never
  if (css['transform-origin'] !== undefined) {
    const parts = split(css['transform-origin']).slice(0, 2).map(part => /^[a-z]+$/u.test(part) ? part : resolveLengths(part, context))
    box.transformOrigin = parts.join(' ')
  }
}

/** Box dimensions, offsets and spacing. */
function size(css: Longhands, box: Style, context: { em: number }): void {
  const absolute = css['position'] === 'absolute' || css['position'] === 'fixed'
  const held: Record<string, number> = {}
  let capped: number | undefined
  const set = (name: string, property: string): void => {
    const text = css[property]
    if (text === undefined) return
    if (text === 'auto') { if (name.startsWith('margin')) box[name] = 'auto'; return }
    // `min(760px, 100%)` caps a fluid width: both terms apply, whichever is smaller.
    if (name === 'width') {
      const parts = /^min\(/u.test(text) ? split(text.slice(4, -1), ',').map(part => length(part, context)) : []
      const fluid = parts.find(part => part !== undefined && part.pct !== 0 && part.px === 0)
      const cap = parts.find(part => part !== undefined && part.pct === 0)
      if (parts.length === 2 && fluid !== undefined && cap !== undefined) { box.width = `${fluid.pct}%`; capped = cap.px; return }
    }
    const down = name === 'height' || name === 'top' || name === 'bottom' || name.endsWith('Height')
    const value = length(text, down ? { ...context, down } : context)
    if (value === undefined) return
    if (value.pct !== 0 && value.px !== 0) {
      if (absolute && OFFSETS[name] !== undefined) {
        // An offset from the box around: the percentage places it, a margin on that side adds the pixels.
        const margin = `margin${OFFSETS[name]}`
        box[name] = `${value.pct}%`
        if (box[margin] !== 'auto') box[margin] = (typeof box[margin] === 'number' ? box[margin] : 0) + value.px
        return
      }
      if (absolute && value.pct === 100 && (name === 'width' || name === 'height')) {
        // As wide as the box around plus some: held by both of its edges.
        const [start, end] = name === 'width' ? ['left', 'right'] as const : ['top', 'bottom'] as const
        const at = (side: string): number | undefined => css[side] === undefined || css[side] === 'auto' ? undefined : length(css[side], context)?.px
        const first = at(start) ?? (at(end) === undefined ? 0 : -value.px - (at(end) as number))
        held[start] = first
        held[end] = -value.px - first
        return
      }
      // A sum of a percentage and pixels has no native form: a full-width sum is margins around a stretched box.
      if (name === 'width' && value.pct === 100) {
        const left = length(css['margin-left'] ?? '0', context)?.px ?? 0
        box.marginRight = -value.px - left
        box.alignSelf = 'stretch'
        return
      }
      box[name] = value.px + value.pct * (down ? getEnv().height : getEnv().width) / 100
      return
    }
    box[name] = native(value)
  }
  set('width', 'width'); set('height', 'height'); set('minWidth', 'min-width'); set('maxWidth', 'max-width'); set('minHeight', 'min-height'); set('maxHeight', 'max-height')
  if (css['max-width'] === 'none') delete box.maxWidth
  if (capped !== undefined) {
    // Both caps hold: the smaller share, and the smaller length.
    if (typeof box.maxWidth === 'string') box.width = `${Math.min(Number.parseFloat(box.width as string), Number.parseFloat(box.maxWidth))}%`
    box.maxWidth = typeof box.maxWidth === 'number' ? Math.min(box.maxWidth, capped) : capped
  }
  for (const side of BOX_SIDES) {
    const name = side.toLowerCase()
    if (box[`margin${side}`] === undefined) set(`margin${side}`, `margin-${name}`)
    set(`padding${side}`, `padding-${name}`)
    if (css['position'] !== undefined && css['position'] !== 'static' && css['position'] !== 'sticky') set(name, name)
  }
  Object.assign(box, held)
  set('rowGap', 'row-gap'); set('columnGap', 'column-gap')
}

/**
 * A box outside the flow is as wide as the positioned box around it with its padding; Yoga leaves the padding out. One
 * that fills it is held by both edges instead.
 */
function fill(css: Longhands, box: Style, outer: Computed): void {
  const free = (side: string): boolean => (css[side] ?? 'auto') === 'auto'
  if (box.width === '100%' && pads(outer, 'paddingLeft', 'paddingRight')) {
    if (free('left') && free('right') ? centres(outer) : box.left === 0 || (free('left') && box.right === 0)) { delete box.width; box.left = 0; box.right = 0 }
  }
  if (box.height === '100%' && pads(outer, 'paddingTop', 'paddingBottom') && (box.top === 0 || (free('top') && box.bottom === 0))) { delete box.height; box.top = 0; box.bottom = 0 }
}
const pads = ({ box }: Computed, one: string, other: string): boolean => [box[one], box[other]].some(value => value !== undefined && value !== 0)
/** Whether a box seats in the middle of its width what states no side of its own. */
const centres = ({ flex, css }: Computed): boolean => flex && (css['flex-direction']?.startsWith('column') === true ? css['align-items'] : css['justify-content']) === 'center'
/** What {@link fill} reads of the box around, as a key. */
const fills = (outer: Computed): string => outer.box.position === 'static' ? '' : `${pads(outer, 'paddingLeft', 'paddingRight')}/${pads(outer, 'paddingTop', 'paddingBottom')}/${centres(outer)}`
const OFFSETS: Readonly<Record<string, string>> = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' }

// Baselines are aligned in `elements.tsx`: the native layout's own baseline alignment aborts debug builds.
const FLEX_VALUES: Readonly<Record<string, string>> = { baseline: 'flex-start', start: 'flex-start', end: 'flex-end', left: 'flex-start', right: 'flex-end', normal: 'stretch', 'self-start': 'flex-start', 'self-end': 'flex-end' }
const align = (value: string): string => FLEX_VALUES[value] ?? value.replace(/^(?:safe|unsafe|first|last) /u, '')

/**
 * Distance from an item's top margin edge to its first baseline. The bundled faces share their metrics (ascent 0.966 em,
 * descent 0.286 em), centred in the line; an item without text, such as an icon, stands on its lower edge.
 */
export function firstBaseline(style: Computed, tag: string): number {
  const { box, text } = style
  const px = (value: unknown): number => typeof value === 'number' ? value : 0
  const above = px(box.marginTop) + px(box.borderTopWidth) + px(box.paddingTop)
  if (tag === 'svg' || tag === 'img') return above + px(box.height)
  return above + (text.lineHeight ?? style.fontSize * 1.252) / 2 + style.fontSize * 0.34
}

/**
 * How far a box in a line of text reaches below the line's baseline. Native text stands such a box on the baseline.
 * @param style - the box.
 * @param tag - its element.
 * @param size - the font size around it.
 * @param height - its height, when stated.
 * @param picture - whether it holds an icon and no text, which stands on its lower edge.
 * @returns the distance in points.
 */
export function depth(style: Computed, tag: string, size: number, height: number | undefined, picture = false): number {
  const { box, text } = style
  const px = (value: unknown): number => typeof value === 'number' ? value : 0
  const place = style.css['vertical-align'] ?? 'baseline'
  if (place === 'middle' && height !== undefined) return height / 2 - size * 0.26
  const raised = length(place, { em: style.fontSize })
  const own = tag === 'svg' || tag === 'img' || tag === 'input' || (height !== undefined && box.paddingTop === undefined) ? 0
    : picture ? px(box.paddingBottom) + px(box.borderBottomWidth)
    // Letters centred in a stated height, whatever their line takes of it.
    : style.flex && height !== undefined && box.alignItems === 'center' && box.boxSizing !== 'content-box' ? (height - px(box.paddingTop) + px(box.paddingBottom)) / 2 - style.fontSize * 0.34
    : (text.lineHeight ?? style.fontSize * 1.252) / 2 - style.fontSize * 0.34 + px(box.paddingBottom) + px(box.borderBottomWidth)
  return own + px(box.marginBottom) - (raised === undefined ? 0 : raised.px + raised.pct / 100 * (text.lineHeight ?? style.fontSize * 1.252))
}

/** How far below the baseline the font reaches that iOS assumes for a box in a line of text: the system's, at 14 points. */
const ASSUMED_DESCENT = 3.38
/**
 * How much too low iOS stands a box in a line of text: React Native raises the letters to the middle of the line's
 * height there and leaves the boxes behind, and it takes the letters to reach below the line as far as the font iOS
 * assumes, not as far as their own.
 * @param paragraph - the text the line is in.
 * @returns the distance in points.
 */
export function sag(paragraph: Computed): number {
  if (Platform.OS !== 'ios') return 0
  const { fontSize, text } = paragraph
  return (text.lineHeight === undefined ? 0 : (text.lineHeight - fontSize * 1.252) / 2) + fontSize * 0.286 - ASSUMED_DESCENT
}

/** The platform's own fixed-width face, which `ui-monospace` and `monospace` name. */
const MONOSPACE = Platform.OS === 'ios' ? 'Menlo' : 'monospace'

/** The slanted cut of each upright cut that has one (`scripts/slant-fonts.py`). */
const SLANTED: Readonly<Record<string, string>> = { 'GoogleSansFlex-Regular': 'GoogleSansFlex-Italic', 'GoogleSansFlex-Medium': 'GoogleSansFlex-MediumItalic' }

const faces = new Map<string, readonly [regular: string, medium: string]>()
/** Font family for a CSS stack and weight; the app bundles the two cuts of each web face it uses. */
function fontFamily(stack: string, weight: number): string {
  let known = faces.get(stack)
  if (known === undefined) faces.set(stack, known = /^\s*["']?Google Sans Code/iu.test(stack) ? ['GoogleSansCode-Regular', 'GoogleSansCode-Medium'] : /mono|code/iu.test(stack) ? [MONOSPACE, MONOSPACE] : ['GoogleSansFlex-Regular', 'GoogleSansFlex-Medium'])
  return known[weight >= 500 ? 1 : 0]
}

/** Whether a box takes part in the flow its siblings stack in. */
export function inFlow(style: Computed): boolean { return style.box.position !== 'absolute' && style.display !== 'none' && !style.inline }
/** Whether a first child's margin reaches past its parent's top edge: nothing separates the two. */
function passesMargin(style: Computed): boolean {
  const { box } = style
  return style.margin !== undefined && !style.flex && !style.inline && box.overflow === undefined && !Number(box.paddingTop ?? 0) && box.borderTopWidth === undefined
}

const EMPTY_VARS: Record<string, string> = {}

/** Number of an object, for keys. */
const ids = new WeakMap<object, number>()
let lastId = 0
function idOf(value: object): number {
  let id = ids.get(value)
  if (id === undefined) ids.set(value, id = ++lastId)
  return id
}

/** What a computed style hands to the boxes inside it, as a key: equal keys style equal children equally. */
const legacies = new WeakMap<Computed, number>()
const legacyIds = new Map<string, number>()
function legacy(style: Computed): number {
  let id = legacies.get(style)
  if (id !== undefined) return id
  const key = `${idOf(style.vars)}|${handsOn(style)}`
  id = legacyIds.get(key)
  if (id === undefined) legacyIds.set(key, id = legacyIds.size + 1)
  legacies.set(style, id)
  return id
}
/** The same without the custom properties. */
const handed = new WeakMap<Computed, string>()
function handsOn(style: Computed): string {
  let key = handed.get(style)
  if (key !== undefined) return key
  const { css } = style
  key = `${style.fontSize}|${style.display}|${style.definite}|${style.fits}|${style.margin}|${passesMargin(style)}|${css['flex-direction']}|${css['align-items']}|${css['pointer-events']}|${style.columns}|${css['grid-template-rows']}|${fills(style)}`
  for (const name of INHERITED) key += `|${css[name]}`
  handed.set(style, key)
  return key
}

const varsApart = new WeakMap<object, WeakMap<object, ReadonlySet<string>>>()
/** @returns the custom properties two styles state differently, or undefined when boxes inside inherit anything else that differs. */
export function handedApart(a: Computed, b: Computed): ReadonlySet<string> | undefined {
  if (a.version !== b.version || handsOn(a) !== handsOn(b)) return undefined
  let known = varsApart.get(a.vars)
  if (known === undefined) varsApart.set(a.vars, known = new WeakMap())
  let apart = known.get(b.vars)
  if (apart !== undefined) return apart
  const names = new Set<string>()
  // eslint-disable-next-line guard-for-in -- a style's variables stand on its parent's
  if (a.vars !== b.vars) { for (const name in a.vars) if (a.vars[name] !== b.vars[name]) names.add(name); for (const name in b.vars) if (!(name in a.vars)) names.add(name) }
  known.set(b.vars, apart = names)
  return apart
}

/** Styles of the current version by everything they depend on. */
const shared = new Map<string, Computed>()
let sharedVersion = -1

/** The box layout sees around a node: `display: contents` elements draw none. */
function holderOf(node: StyleNode): Computed | undefined {
  let holder = node.parent
  while (holder !== undefined && compute(holder).display === 'contents') holder = holder.parent
  return holder === undefined ? undefined : compute(holder)
}

/** Compute a node's style once per window and theme state; nodes that depend on the same facts share one style. */
export function compute(node: StyleNode): Computed {
  const cached = node.computed as Computed | undefined
  const version = styleVersion()
  if (cached?.version === version) return cached
  if (sharedVersion !== version) { shared.clear(); legacyIds.clear(); sharedVersion = version }
  const parent = node.parent === undefined ? undefined : compute(node.parent)
  const outer = holderOf(node)
  const set = node.rules()
  const borrowed = set.borrows || (node.inline !== undefined && Object.entries(node.inline).some(([name, value]) => borrows(name, value)))
  let key = `${node.pseudoOf === undefined ? node.tag : ':'}|${set.id}|${parent === undefined ? '' : borrowed ? `=${idOf(parent)}` : legacy(parent)}|${outer === undefined ? '' : outer === parent ? '^' : legacy(outer)}|${node.inlineKey()}`
  // Only the rows of a grid that share its height tell places after the first apart.
  if (node.position !== undefined) key += `|${outer?.css['grid-template-rows']?.includes('fr') === true ? node.position.index : node.position.index === 0}|${node.position.above}`
  if (node.match.attributes['data-leaving'] !== undefined) key += '|leaving'
  let style = shared.get(key)
  if (style === undefined) shared.set(key, style = cascade(node, set, parent, outer, version))
  node.computed = style
  return style
}

/** A declaration's longhands with its variables filled in; an undefined one is taken out. */
interface Settled { readonly text: string; readonly longhands: readonly (readonly [name: string, value: string | undefined])[] }
/** What a shorthand resets without stating a value for it. */
const RESETS: Readonly<Record<string, readonly string[]>> = { background: ['background-position', 'background-size', 'background-repeat', 'background-clip'] }
const settled = new Map<string, Settled>()
const filled = new WeakMap<object, Map<string, Settled | undefined>>()
function settle(property: string, value: string, vars: Record<string, string>): Settled | undefined {
  if (value.includes('var(')) {
    let known = filled.get(vars)
    if (known === undefined) filled.set(vars, known = new Map())
    const key = `${property}:${value}`
    if (!known.has(key)) { const text = substitute(value, vars); known.set(key, text === undefined ? undefined : settle(property, text, vars)) }
    return known.get(key)
  }
  const key = `${property}:${value}`
  let known = settled.get(key)
  if (known === undefined) {
    const text = plainColors(value)
    const out: Longhands = {}
    expand(out, property, text)
    const reset = RESETS[property]?.filter(name => out[name] === undefined).map(name => [name, undefined] as const) ?? []
    if (settled.size > 8000) settled.clear()
    settled.set(key, known = { text, longhands: [...Object.entries(out), ...reset] })
  }
  return known
}

const knownVars = new Map<string, Record<string, string>>()
/**
 * One object per distinct set of custom properties. An element that states its variables again with the values they
 * had passes on what it passed on before, so nothing inside it computes or draws anew.
 */
function sameVars(key: string, vars: Record<string, string>): Record<string, string> {
  const known = knownVars.get(key)
  if (known !== undefined) return known
  if (knownVars.size > 2000) knownVars.clear()
  knownVars.set(key, vars)
  return vars
}

/** The custom properties an element has: its parent's, with what its rules and its own style state over them. */
function varsOf(node: StyleNode, set: RuleSet, outer: Record<string, string>): Record<string, string> {
  const inline = node.inline === undefined ? [] : Object.entries(node.inline).filter(([property]) => property.startsWith('--'))
  if (set.variables.length === 0 && inline.length === 0) return outer
  const key = `${idOf(outer)}|${set.id}|${inline.length === 0 ? '' : JSON.stringify(inline)}`
  const known = knownVars.get(key)
  if (known !== undefined) return known
  const vars = Object.create(outer) as Record<string, string>
  for (const [property, value] of set.variables) vars[property] = value
  for (const [property, value] of inline) vars[property] = value
  // A variable stated in terms of others takes its value here, where it is declared, not where it is read.
  for (const name of Object.keys(vars)) { const value = substitute(vars[name] as string, vars); if (value === undefined) delete vars[name]; else vars[name] = value }
  const shared = sameVars(`${idOf(outer)}=${JSON.stringify(vars)}`, vars)
  knownVars.set(key, shared)
  return shared
}

function cascade(node: StyleNode, set: RuleSet, parent: Computed | undefined, outer: Computed | undefined, version: number): Computed {
  const vars = varsOf(node, set, parent?.vars ?? EMPTY_VARS)

  const css: Longhands = {}
  for (const name of INHERITED) if (parent?.css[name] !== undefined) css[name] = parent.css[name]
  const apply = (property: string, value: string): void => {
    const found = settle(property, value, vars)
    if (found === undefined) return
    const { text: resolved, longhands } = found
    const before = resolved === 'inherit' || resolved === 'unset' || resolved === 'initial' ? parent?.css : undefined
    if (before !== undefined && property !== 'font') {
      for (const [name, stated] of longhands) {
        if (stated === undefined) continue
        const inherited = (INHERITED as readonly string[]).includes(name)
        if (resolved === 'inherit' || (resolved === 'unset' && inherited)) { if (before[name] !== undefined) css[name] = before[name] as string; else delete css[name] }
        else delete css[name]
      }
      return
    }
    for (const [name, stated] of longhands) if (stated === undefined) delete css[name]; else css[name] = stated
    if (property === 'font' && resolved === 'inherit') for (const name of ['font-style', 'font-weight', 'font-size', 'line-height', 'font-family']) css[name] = parent?.css[name] ?? 'normal'
  }
  for (const [property, value] of UA[node.tag] ?? []) apply(property, value)
  for (const [property, value] of set.properties) apply(property, value)
  if (node.inline !== undefined) for (const [property, value] of Object.entries(node.inline)) if (!property.startsWith('--')) apply(property, value)

  const parentSize = parent?.fontSize ?? 16
  const sizeText = css['font-size']
  const parsed = sizeText === undefined ? undefined : length(sizeText, { em: parentSize })
  const inheritedSize = sizeText !== undefined && sizeText === parent?.css['font-size'] ? parent.fontSize : undefined
  const fontSize = inheritedSize ?? (parsed === undefined ? parentSize : parsed.pct !== 0 ? parentSize * parsed.pct / 100 : parsed.px)
  css['font-size'] = `${fontSize}px`
  const context = /mono|code/iu.test(css['font-family'] ?? '') ? { em: fontSize, digit: CODE_DIGIT } : { em: fontSize }
  if (css['color'] === undefined || /^currentcolor$/iu.test(css['color'])) css['color'] = parent?.css['color'] ?? '#000'
  const color = css['color']

  const tagInline = node.pseudoOf !== undefined || INLINE_TAGS.has(node.tag)
  let display = css['display'] ?? (tagInline ? 'inline' : INLINE_BLOCK_TAGS.has(node.tag) ? 'inline-block' : 'block')
  const position = css['position'] ?? 'static'
  const outOfFlow = position === 'absolute' || position === 'fixed'
  // Flex items and out-of-flow boxes are blockified.
  if (outer?.flex === true || outOfFlow) display = display === 'inline-flex' ? 'flex' : display === 'inline-grid' ? 'grid' : display === 'inline-block' || display === 'inline' ? 'block' : display
  const grid = display === 'grid' || display === 'inline-grid'
  const flex = display === 'flex' || display === 'inline-flex' || grid || display === '-webkit-box'
  const inline = display === 'inline' || display.startsWith('inline-')

  // These hold what is placed inside them, as a positioned box does.
  const holds = ['backdrop-filter', 'filter', 'transform'].some(name => (css[name] ?? 'none') !== 'none')
  const box: Style = { position: outOfFlow ? 'absolute' : position === 'static' && !holds ? 'static' : 'relative' }
  if (display === 'none') box.display = 'none'
  if (css['box-sizing'] !== 'border-box') box.boxSizing = 'content-box'
  size(css, box, context)
  if (outOfFlow && outer !== undefined && outer.box.position !== 'static') fill(css, box, outer)
  paint(css, box, context, color)
  // A background clipped to the glyphs is their colour.
  const glyphs = css['background-clip'] === 'text' && css['-webkit-text-fill-color'] === 'transparent' ? box.backgroundColor : undefined
  if (css['background-clip'] === 'text') { delete box.backgroundColor; delete box['experimental_backgroundImage'] }
  if (css['aspect-ratio'] !== undefined && css['aspect-ratio'] !== 'auto') box.aspectRatio = css['aspect-ratio'].replaceAll(/\s/gu, '') as never
  // Yoga takes the height from the width before it caps that width.
  if (box.aspectRatio !== undefined && typeof box.maxWidth === 'number' && (css['height'] ?? 'auto') === 'auto') {
    const [across = 1, down = 1] = String(box.aspectRatio).split('/').map(Number)
    box.maxHeight ??= box.maxWidth * down / across
  }
  if (css['z-index'] !== undefined && css['z-index'] !== 'auto') box.zIndex = Number(css['z-index'])

  const columnsText = grid ? css['grid-template-columns'] : undefined
  if (flex) {
    if (grid) {
      box.flexDirection = 'column'
      const items = css['align-items']
      const across = css['justify-items']
      if (across !== undefined && across !== 'normal') box.alignItems = align(across) as never
      if (items !== undefined && items !== 'normal' && items !== 'stretch') box.justifyContent = align(items) as never
      if (css['justify-content'] !== undefined) box.alignItems = align(css['justify-content']) as never
      if (css['align-content'] !== undefined) box.justifyContent = align(css['align-content']) as never
    } else {
      box.flexDirection = display === '-webkit-box' ? 'column' : (css['flex-direction'] ?? 'row') as never
      if (css['align-items'] !== undefined) box.alignItems = align(css['align-items']) as never
      if (css['justify-content'] !== undefined) box.justifyContent = align(css['justify-content']).replace('stretch', 'flex-start') as never
      if (css['flex-wrap'] !== undefined) box.flexWrap = css['flex-wrap'] as never
      if (css['align-content'] !== undefined && css['flex-wrap']?.startsWith('wrap') === true) box.alignContent = align(css['align-content']) as never
    }
  }

  const clipX = css['overflow-x'] ?? 'visible'
  const clipY = css['overflow-y'] ?? 'visible'
  // Native boxes clip both axes or neither; `clip visible` asks for the open axis, and the window ends the other.
  const open = (clipX === 'clip' && clipY === 'visible') || (clipX === 'visible' && clipY === 'clip')
  if (!open && (clipX !== 'visible' || clipY !== 'visible')) box.overflow = 'hidden'
  const text = textStyle(css, fontSize, typeof glyphs === 'string' && glyphs !== 'transparent' ? glyphs : color)

  let yields = false
  if (!outOfFlow && outer !== undefined) {
    if (outer.flex && outer.display !== 'grid' && outer.display !== 'inline-grid') {
      const column = outer.css['flex-direction']?.startsWith('column') === true
      box.flexGrow = Number(css['flex-grow'] ?? 0)
      const basis = css['flex-basis']
      if (basis !== undefined && basis !== 'auto' && basis !== 'content') {
        const value = length(basis, context)
        // In a row as wide as its content, CSS counts a flexible item at its content's width; Yoga would count nothing.
        // The same holds in a column whose height its content makes.
        if (value !== undefined && (value.pct + value.px !== 0 ? !(column && value.pct !== 0 && !outer.definite) : column ? outer.definite : !outer.fits)) {
          // Yoga resolves a basis in percent once and keeps it when the row changes its width; it resolves a size each time.
          if (value.pct !== 0) box[column ? 'height' : 'width'] = native(value)
          else box.flexBasis = value.px === 0 ? '0%' : value.px
        }
      }
      // CSS keeps a flex item at its content's size unless it states a minimum or clips; Yoga has no such floor.
      const free: boolean = css[column ? 'min-height' : 'min-width'] !== undefined || (column ? clipY : clipX) !== 'visible'
      const rigid = column || length(css['width'] ?? 'auto', context)?.pct === 0 || /^(?:nowrap|pre)$/u.test(css['white-space'] ?? '')
      yields = !column && !free && !rigid && flex && css['flex-direction']?.startsWith('column') !== true
      box.flexShrink = free || !rigid ? Number(css['flex-shrink'] ?? 1) : 0
      if (free && box.minWidth === undefined && !column) box.minWidth = 0
      // Stretching goes along the height here: across a row, growing into its own negative margins makes a box wider than the row.
      if (!column && box.alignSelf === 'stretch' && (css['margin-right'] ?? 'auto') !== 'auto') { delete box.alignSelf; Object.assign(box, { flexGrow: 1, flexShrink: 1, minWidth: 0 }) }
      if (css['align-self'] !== undefined && css['align-self'] !== 'auto') box.alignSelf = align(css['align-self']) as never
    } else if (outer.flex) {
      if (css['justify-self'] !== undefined) box.alignSelf = align(css['justify-self']) as never
      // In a grid of one column the row with a share of the height gives way and grows as a flexible item does.
      const rows = outer.css['grid-template-rows']
      if (rows?.includes('fr') === true && split(outer.css['grid-template-columns'] ?? '').length < 2) {
        const share = /([\d.]+)fr\)?$/u.exec(split(rows)[(Number.parseInt(css['grid-row'] ?? '', 10) || (node.position?.index ?? 0) + 1) - 1] ?? '')
        box.flexShrink = share === null ? 0 : 1
        if (share !== null) Object.assign(box, { flexGrow: Number(share[1]), flexBasis: 0, minHeight: 0 })
      }
    } else if (inline || (node.tag === 'button' && (css['width'] ?? 'auto') === 'auto') || /^(?:fit-content|max-content|min-content)$/u.test(css['width'] ?? '')) {
      const along = outer.css['text-align']
      box.alignSelf = along === 'center' ? 'center' : along === 'right' || along === 'end' ? 'flex-end' : 'flex-start'
      box.maxWidth ??= '100%'
    }
  }
  if (outer === undefined || (!outer.flex && !outOfFlow && box.flexShrink === undefined)) box.flexShrink = 0

  // Vertical margins of blocks that touch become the larger of the two instead of their sum.
  const collapses = outer !== undefined && !outer.flex && !outOfFlow && !inline && typeof box.marginTop === 'number' && box.marginTop > 0
  if (collapses && node.position !== undefined) {
    const touching = node.position.above ?? (node.position.index === 0 && passesMargin(outer) ? outer.margin : 0)
    if (typeof touching === 'number' && touching > 0) box.marginTop = Math.max(0, (box.marginTop as number) - touching)
  }

  const heightText = css['height']
  const stated = heightText === undefined || heightText === 'auto' ? undefined : length(heightText, context)
  const stretched = outer !== undefined && outer.definite && outer.flex && !outOfFlow && (outer.css['flex-direction']?.startsWith('column') === true
    ? Number(css['flex-grow'] ?? 0) > 0
    : heightText === undefined && !/^(?:center|flex-start|flex-end|start|end|baseline)$/u.test(css['align-self'] ?? outer.css['align-items'] ?? 'stretch'))
  const definite = stated !== undefined ? stated.pct === 0 || outer === undefined || outer.definite || outOfFlow
    : (outOfFlow && css['top'] !== undefined && css['top'] !== 'auto' && css['bottom'] !== undefined && css['bottom'] !== 'auto') || stretched || box.aspectRatio !== undefined
  // A percentage of a height that depends on its content is `auto`.
  if (!outOfFlow && outer !== undefined && !outer.definite) for (const name of ['height', 'minHeight', 'maxHeight'] as const) if (typeof box[name] === 'string') delete box[name]
  // A least size above the most wins in CSS. Yoga sizes the box by the one and the boxes around it by the other.
  if (typeof box.minHeight === 'number' && typeof box.maxHeight === 'number' && box.minHeight > box.maxHeight) delete box.maxHeight
  if (typeof box.minWidth === 'number' && typeof box.maxWidth === 'number' && box.minWidth > box.maxWidth) delete box.maxWidth
  // In a column, a box as high as the column gives way to what stands beside it. Yoga measures the boxes around it with
  // that full height, which then stand out of the column.
  if (!outOfFlow && outer?.flex === true && outer.css['flex-direction']?.startsWith('column') === true && box.height === '100%' && box.minHeight === 0 && box.flexShrink !== 0) {
    delete box.height
    box.flexGrow = 1
    box.flexBasis = 0
  }

  // The items of a grid's row are as high as the highest: each stands in a cell of its own (`gridRows`), which it fills.
  if (!outOfFlow && outer?.columns !== undefined && (outer.columns.includes('repeat(') || split(outer.columns).length > 1) && box.height === undefined && box.aspectRatio === undefined && /^(?:stretch|normal)$/u.test(css['align-self'] === undefined || css['align-self'] === 'auto' ? outer.css['align-items'] ?? 'stretch' : css['align-self'])) box.flexGrow = 1

  const autoWidth = /^(?:auto|fit-content|max-content|min-content)$/u.test(css['width'] ?? 'auto')
  const beside = outer !== undefined && outer.flex && outer.display !== 'grid' && outer.display !== 'inline-grid'
  const fits = autoWidth && ((css['width'] ?? 'auto') !== 'auto' ? true
    : outOfFlow ? !((css['left'] ?? 'auto') !== 'auto' && (css['right'] ?? 'auto') !== 'auto')
      : outer === undefined ? false
        : beside && outer.css['flex-direction']?.startsWith('column') !== true ? (Number(css['flex-grow'] ?? 0) === 0 && !/^-?[\d.]/u.test(css['flex-basis'] ?? 'auto')) || outer.fits
          : beside && !/^(?:stretch|normal)$/u.test(css['align-self'] === undefined || css['align-self'] === 'auto' ? outer.css['align-items'] ?? 'stretch' : css['align-self']) ? true
            : inline || node.tag === 'button' ? true : outer.fits)

  const clampLines = Number(css['-webkit-line-clamp'] ?? css['line-clamp'])
  // `pre` keeps the breaks of its text; cut off with an ellipsis it holds one line in this product.
  const single = css['white-space'] === 'nowrap' || (css['white-space'] === 'pre' && css['text-overflow'] === 'ellipsis')
  const lines = clampLines > 0 ? clampLines : single ? 1 : undefined
  // What a hidden box holds goes with it, at the end of the box's own transition.
  if (css['visibility'] === 'hidden' && parent?.css['visibility'] !== 'hidden') { box.opacity = 0; box.pointerEvents = 'none' }
  const pointer = css['pointer-events']
  // A window on its way out shuts all it holds by itself: passed on, the value would draw every element in it again.
  if (pointer === 'none' && node.match.attributes['data-leaving'] !== undefined) { box.pointerEvents = 'none'; delete css['pointer-events'] } else if (pointer === 'none') box.pointerEvents = 'box-none'

  const scope = set.animates
  const plays: Play[] = []
  const folds: Fold[] = []
  const animated = animations(css, box, scope, vars, context, color, plays, folds)
  const driven = canMove ? drive(css, plays) : undefined
  const moved = transitions(css, box)
  const layer = transitionRows(css).find(row => row.property === 'z-index')
  const blur = /blur\(([^)]*(?:\([^)]*\))?[^)]*)\)/u.exec(css['backdrop-filter'] ?? '')
  return {
    version, vars, css, fontSize, display, flex, inline, fixed: position === 'fixed', box, text, lines,
    scrollX: clipX === 'auto' || clipX === 'scroll', scrollY: clipY === 'auto' || clipY === 'scroll',
    blur: blur === null ? 0 : length(blur[1] ?? '0', context)?.px ?? 0,
    mask: maskOf(css, scope, vars, context),
    columns: columnsText === undefined || columnsText === 'none' ? undefined : columnsText,
    moving: animated || moved, driven, fold: folds[0], lag: layer === undefined ? 0 : milliseconds(layer.duration) + milliseconds(layer.delay),
    yields, selectable: css['user-select'] === 'text' || css['user-select'] === 'all',
    sticky: position !== 'sticky' ? undefined : { top: length(css['top'] ?? 'auto', context)?.px, bottom: length(css['bottom'] ?? 'auto', context)?.px },
    fits, definite, collapses, margin: outer?.flex === true || outOfFlow ? undefined : length(css['margin-top'] ?? '0', context)?.px,
  }
}

/** Whether two styles draw the same, custom properties aside. */
export function sameStyle(a: Computed, b: Computed): boolean {
  if (a === b) return true
  let known = compared.get(a)
  if (known === undefined) compared.set(a, known = new WeakMap())
  let same = known.get(b)
  if (same === undefined) known.set(b, same = (Object.keys(a) as (keyof Computed)[]).every(name => name === 'version' || name === 'vars' || (name === 'css' ? sameCss(a.css, b.css) : equal(a[name], b[name]))))
  return same
}
/**
 * Whether two sets of values draw the same. `visibility` is left out: the element that turns hidden takes it as
 * opacity in its box, which hides what is in it, so an element that only inherits it draws as before.
 */
function sameCss(a: Longhands, b: Longhands): boolean {
  if (a === b) return true
  let count = 0
  for (const name in a) { if (name === 'visibility') continue; if (a[name] !== b[name]) return false; count += 1 }
  for (const name in b) if (name !== 'visibility') count -= 1
  return count === 0
}
/** Many elements share a style and go from one to the same other. */
const compared = new WeakMap<Computed, WeakMap<Computed, boolean>>()
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every(name => equal((a as Record<string, unknown>)[name], (b as Record<string, unknown>)[name]))
}

function textStyle(css: Longhands, fontSize: number, color: string): Style {
  const weightText = css['font-weight'] ?? '400'
  // The product draws nothing above weight 500; heavier CSS weights use the medium cut.
  const weight = weightText === 'bold' || weightText === 'bolder' ? 700 : weightText === 'normal' ? 400 : Number(weightText) || 400
  // Native text refuses a size of nothing, which a stylesheet states to fold a line away.
  const style: Style = { color, fontSize: Math.max(fontSize, 0.01), fontFamily: fontFamily(css['font-family'] ?? '', weight) }
  // Android slants the letters of a face without an italic cut, as a browser does; iOS draws them upright, so the app carries slanted cuts of its text face.
  if (css['font-style'] === 'italic') {
    const slanted = Platform.OS === 'ios' ? SLANTED[style.fontFamily as string] : undefined
    if (slanted === undefined) style.fontStyle = 'italic'
    else style.fontFamily = slanted
  }
  const line = css['line-height']
  if (line !== undefined && line !== 'normal') {
    const value = length(line, { em: fontSize })
    if (value !== undefined) style.lineHeight = value.pct !== 0 ? fontSize * value.pct / 100 : /^[\d.]+$/u.test(line.trim()) ? fontSize * value.px : value.px
  } else if (String(style.fontFamily).startsWith('GoogleSans')) {
    // The face's own line, its ascent and descent rounded as a browser rounds them; native text measures it taller.
    style.lineHeight = Math.max(Math.round(fontSize * 0.966) + Math.round(fontSize * 0.286), 1)
  }
  if (style.lineHeight !== undefined) style.lineHeight -= getEnv().lowered
  const spacing = css['letter-spacing']
  if (spacing !== undefined && spacing !== 'normal') { const value = length(spacing, { em: fontSize }); if (value !== undefined) style.letterSpacing = value.px }
  const along = css['text-align']
  if (along !== undefined) style.textAlign = (along === 'start' ? 'left' : along === 'end' ? 'right' : along) as never
  if (css['text-transform'] !== undefined && css['text-transform'] !== 'none') style.textTransform = css['text-transform'] as never
  if (css['font-variant-numeric'] === 'tabular-nums') style.fontVariant = ['tabular-nums']
  const decoration = css['text-decoration']
  if (decoration !== undefined) style.textDecorationLine = /underline/u.test(decoration) ? 'underline' : /line-through/u.test(decoration) ? 'line-through' : 'none'
  style['includeFontPadding'] = false
  return style
}

/** CSS value text: splitting, `var()` substitution, and lengths including `calc()`, `min()`, `max()` and `clamp()`. */

import { processColor } from 'react-native'
import { getEnv, styleVersion } from './env'

/** A length as a sum of pixels and a percentage of the reference box. */
export interface Length { readonly px: number; readonly pct: number }

/** Split on top-level whitespace, or on `separator` when given. */
export function split(text: string, separator?: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let current = ''
  for (const ch of text) {
    if (quote !== '') { current += ch; if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === '\'') { quote = ch; current += ch; continue }
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (depth === 0 && (separator === undefined ? /\s/u.test(ch) : ch === separator)) {
      if (current.trim() !== '') out.push(current.trim())
      current = ''
    } else current += ch
  }
  if (current.trim() !== '') out.push(current.trim())
  return out
}

/** Index of the parenthesis closing the one before `from`. */
function closing(text: string, from: number): number {
  let depth = 1
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i
  }
  return text.length
}

/** Substitute `var()`; undefined when a variable is missing without a fallback, which voids the declaration. */
export function substitute(text: string, vars: Readonly<Record<string, string>>, depth = 0): string | undefined {
  let out = text
  if (depth > 30) return undefined
  for (;;) {
    const at = out.indexOf('var(')
    if (at === -1) return out
    const end = closing(out, at + 4)
    const inner = out.slice(at + 4, end)
    const comma = inner.indexOf(',')
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim()
    const own = vars[name]
    let value = own === undefined ? undefined : substitute(own, vars, depth + 1)
    if (value === undefined && comma !== -1) value = substitute(inner.slice(comma + 1).trim(), vars, depth + 1)
    if (value === undefined) return undefined
    out = out.slice(0, at) + value + out.slice(end + 1)
  }
}

/** Width of a digit in the text face, and in the code face, in em. */
const DIGIT = 0.6695
export const CODE_DIGIT = 0.6

export interface LengthContext { readonly em: number; readonly lineHeight?: number; /** The digit's width in em. */ readonly digit?: number; /** Whether a percentage is one of the height. */ readonly down?: boolean }

const TOKEN = /\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)|\s*([a-z-]+)\(|\s*([()+*/,-])/iyu

const lengths = new Map<string, Length | undefined>()
let lengthsVersion = -1
/** Parse one length or math expression; undefined for keywords and unsupported units. Each text is parsed once per window state. */
export function length(text: string, context: LengthContext): Length | undefined {
  if (lengthsVersion !== styleVersion() || lengths.size > 5000) { lengths.clear(); lengthsVersion = styleVersion() }
  const key = `${text}|${context.em}|${context.lineHeight}|${context.digit}|${context.down}`
  let known = lengths.get(key)
  if (known === undefined && !lengths.has(key)) lengths.set(key, known = parseLength(text, context))
  return known
}
function parseLength(text: string, context: LengthContext): Length | undefined {
  const source = text.trim()
  let at = 0
  type Token = { n?: Length; unitless?: boolean; fn?: string; op?: string }
  const read = (operand: boolean): Token | undefined => {
    TOKEN.lastIndex = at
    const saved = at
    const match = TOKEN.exec(source)
    if (match === null) return undefined
    at = TOKEN.lastIndex
    if (match[1] !== undefined) {
      // After an operand, a leading sign is the binary operator.
      if (!operand && /^[+-]/u.test(match[1])) {
        const sign = match[1][0] as string
        at = source.indexOf(sign, saved) + 1
        return { op: sign }
      }
      const n = unit(Number.parseFloat(match[1]), (match[2] ?? '').toLowerCase(), context)
      return n === undefined ? undefined : { n, unitless: match[2] === '' }
    }
    if (match[3] !== undefined) return { fn: match[3].toLowerCase() }
    return { op: match[4] as string }
  }
  interface Term { n: Length; unitless: boolean }
  const primary = (): Term | undefined => {
    const token = read(true)
    if (token === undefined) return undefined
    if (token.n !== undefined) return { n: token.n, unitless: token.unitless === true }
    if (token.op === '-') { const inner = primary(); return inner && { n: scale(inner.n, -1), unitless: inner.unitless } }
    if (token.op === '(') { const inner = sum(); read(false); return inner }
    if (token.fn === 'env') {
      const end = closing(source, at)
      const [name = '', fallback] = split(source.slice(at, end), ',')
      at = end + 1
      const side = /^safe-area-inset-(top|right|bottom|left)$/u.exec(name)?.[1] as keyof ReturnType<typeof getEnv>['insets'] | undefined
      const n = side === undefined ? length(fallback ?? '0px', context) : { px: getEnv().insets[side], pct: 0 }
      return n && { n, unitless: false }
    }
    if (token.fn !== undefined) {
      const args: Term[] = []
      for (;;) {
        const value = sum()
        if (value === undefined) return undefined
        args.push(value)
        const next = read(false)
        if (next?.op === ')' || next === undefined) break
        if (next.op !== ',') return undefined
      }
      const [first, second, third] = args
      if (first === undefined) return undefined
      const unitless = first.unitless
      const whole = context.down === true ? getEnv().height : getEnv().width
      const size = (n: Length): number => n.px + n.pct * whole / 100
      const pick = (better: (a: number, b: number) => boolean): Term =>
        ({ n: args.map(arg => arg.n).reduce((a, b) => better(size(b), size(a)) ? b : a), unitless })
      if (token.fn === 'calc') return first
      if (token.fn === 'min') return pick((a, b) => a < b)
      if (token.fn === 'max') return pick((a, b) => a > b)
      if (token.fn === 'clamp' && second !== undefined && third !== undefined) {
        const value = Math.max(size(first.n), Math.min(size(second.n), size(third.n)))
        return { n: { px: value, pct: 0 }, unitless }
      }
      return undefined
    }
    return undefined
  }
  const product = (): Term | undefined => {
    let left = primary()
    for (;;) {
      if (left === undefined) return undefined
      const saved = at
      const token = read(false)
      if (token?.op !== '*' && token?.op !== '/') { at = saved; return left }
      const right = primary()
      if (right === undefined || (token.op === '/' && right.n.px === 0)) return undefined
      if (token.op === '/') left = { n: scale(left.n, 1 / right.n.px), unitless: left.unitless }
      else left = left.unitless ? { n: scale(right.n, left.n.px), unitless: right.unitless } : { n: scale(left.n, right.n.px), unitless: false }
    }
  }
  const sum = (): Term | undefined => {
    let left = product()
    for (;;) {
      if (left === undefined) return undefined
      const saved = at
      const token = read(false)
      if (token?.op !== '+' && token?.op !== '-') { at = saved; return left }
      const right = product()
      if (right === undefined) return undefined
      const sign = token.op === '+' ? 1 : -1
      left = { n: { px: left.n.px + sign * right.n.px, pct: left.n.pct + sign * right.n.pct }, unitless: left.unitless && right.unitless }
    }
  }
  const result = sum()
  return result !== undefined && source.slice(at).trim() === '' ? result.n : undefined
}

function scale(n: Length, by: number): Length { return { px: n.px * by, pct: n.pct * by } }

function unit(value: number, name: string, context: LengthContext): Length | undefined {
  const env = getEnv()
  switch (name) {
    case '': case 'px': return { px: value, pct: 0 }
    case '%': return { px: 0, pct: value }
    case 'rem': return { px: value * env.rem, pct: 0 }
    case 'em': return { px: value * context.em, pct: 0 }
    case 'lh': return { px: value * (context.lineHeight ?? context.em * 1.2), pct: 0 }
    case 'ch': case 'ex': return { px: value * context.em * (context.digit ?? DIGIT), pct: 0 }
    case 'vw': case 'dvw': case 'svw': case 'lvw': case 'cqw': case 'cqi': return { px: value * (env.width - env.insets.left - env.insets.right) / 100, pct: 0 }
    // A browser's window lies between the system's bars, which the app's own reaches under.
    case 'dvh': case 'svh': return { px: value * (env.height - env.insets.top - env.insets.bottom) / 100, pct: 0 }
    case 'vh': case 'lvh': case 'cqh': case 'cqb': return { px: value * env.height / 100, pct: 0 }
    case 'vmin': return { px: value * Math.min(env.width, env.height) / 100, pct: 0 }
    case 'pt': return { px: value * 4 / 3, pct: 0 }
    case 'deg': case 'ms': case 's': case 'fr': return undefined
    default: return undefined
  }
}

/** Rewrite every length inside a value React Native parses itself (shadows, gradients, filters) to plain px. */
export function resolveLengths(text: string, context: LengthContext): string {
  let out = text
  for (;;) {
    const match = /\b(?:calc|min|max|clamp|env)\(/u.exec(out)
    if (match === null) break
    const end = closing(out, match.index + match[0].length)
    const value = length(out.slice(match.index, end + 1), context)
    out = out.slice(0, match.index) + (value === undefined ? '0px' : value.pct !== 0 ? `${value.pct}%` : `${value.px}px`) + out.slice(end + 1)
  }
  return out.replaceAll(/(-?(?:\d+\.?\d*|\.\d+))(rem|em|vw|vh|dvh|dvw)\b/gu, (_whole, number: string, name: string) =>
    `${unit(Number.parseFloat(number), name, context)?.px ?? 0}px`)
}

type Ink = readonly [red: number, green: number, blue: number, alpha: number]

const inks = new Map<string, Ink | undefined>()
/** The channels of a colour React Native knows. */
export function inkOf(text: string): Ink | undefined {
  if (inks.has(text)) return inks.get(text)
  const value = processColor(text)
  const number = typeof value === 'number' ? value >>> 0 : undefined
  const ink = number === undefined ? undefined : [(number >>> 16) & 255, (number >>> 8) & 255, number & 255, (number >>> 24) / 255] as const
  inks.set(text, ink)
  return ink
}
const inkText = ([red, green, blue, alpha]: Ink): string => `rgba(${Math.round(red)}, ${Math.round(green)}, ${Math.round(blue)}, ${Number(alpha.toFixed(4))})`
/** @returns a colour with only a share of its strength, or the colour itself when it cannot be read. */
export function faint(color: string, part: number): string {
  const ink = inkOf(color)
  return ink === undefined ? color : inkText([ink[0], ink[1], ink[2], ink[3] * part])
}
const share = (text: string): number => text.endsWith('%') ? Number.parseFloat(text) / 100 : Number.parseFloat(text)

/** Rewrite the colour functions React Native does not know, innermost first: space-separated `rgb()`, `rgb(from …)`, `color-mix()`. */
export function plainColors(value: string): string {
  let out = value
  if (out.includes('rgb')) {
    out = out.replaceAll(/rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([^)]+?)\s*)?\)/gu, (_match, r: string, g: string, b: string, alpha?: string) => {
      const opacity = alpha === undefined ? 1 : share(alpha)
      return `rgba(${r}, ${g}, ${b}, ${Number.isFinite(opacity) ? opacity : 1})`
    })
    out = out.replaceAll(/rgba?\(\s*from\s+((?:[^()\s]|\([^()]*\))+)\s+r\s+g\s+b\s*(?:\/\s*([\d.]+%?)\s*)?\)/gu, (whole, base: string, alpha?: string) => {
      const ink = inkOf(base)
      return ink === undefined ? whole : inkText([ink[0], ink[1], ink[2], alpha === undefined ? ink[3] : share(alpha)])
    })
  }
  if (out.includes('color-mix(')) out = out.replaceAll(/color-mix\(\s*in\s+[\w-]+(?:\s+\w+\s+hue)?\s*,\s*((?:[^(),]|\([^()]*\))+),\s*((?:[^(),]|\([^()]*\))+)\)/gu, (whole, one: string, two: string) => {
    const [first, second] = [one, two].map((part) => { const row = split(part); const at = row.findIndex(word => /^[\d.]+%$/u.test(word)); return { ink: inkOf(row.filter((_word, index) => index !== at).join(' ')), part: at < 0 ? undefined : share(row[at] as string) } })
    if (first?.ink === undefined || second?.ink === undefined) return whole
    const a = first.part ?? (second.part === undefined ? 0.5 : 1 - second.part)
    const b = second.part ?? 1 - a
    const sum = a + b || 1
    const alpha = (first.ink[3] * a + second.ink[3] * b) / sum
    const channel = (at: 0 | 1 | 2): number => alpha === 0 ? 0 : ((first.ink as Ink)[at] * (first.ink as Ink)[3] * a + (second.ink as Ink)[at] * (second.ink as Ink)[3] * b) / sum / alpha
    return inkText([channel(0), channel(1), channel(2), alpha * Math.min(1, sum)])
  })
  return out
}

/** One stop of a gradient: its colour and, where stated, its place. */
export interface GradientStop { readonly color: string; readonly at: Length | undefined }
/** Read a `linear-gradient()`: its angle in degrees and its stops. */
export function linearGradient(text: string, context: LengthContext): { readonly angle: number; readonly stops: readonly GradientStop[] } | undefined {
  const inside = /^linear-gradient\(([\s\S]*)\)$/u.exec(text.trim())?.[1]
  if (inside === undefined) return undefined
  const rows = split(inside, ',')
  const turn = /^(?:to\s+([\w\s]+)|(-?[\d.]+)(deg|turn|rad|grad))$/u.exec(rows[0]?.trim() ?? '')
  const sides: Readonly<Record<string, number>> = { top: 0, right: 90, bottom: 180, left: 270, 'top right': 45, 'right top': 45, 'bottom right': 135, 'right bottom': 135, 'bottom left': 225, 'left bottom': 225, 'top left': 315, 'left top': 315 }
  const units: Readonly<Record<string, number>> = { deg: 1, turn: 360, rad: 180 / Math.PI, grad: 0.9 }
  const angle = turn === null ? 180 : turn[1] !== undefined ? sides[turn[1].trim()] ?? 180 : Number(turn[2]) * (units[turn[3] ?? 'deg'] ?? 1)
  const stops = rows.slice(turn === null ? 0 : 1).flatMap((row): GradientStop[] => {
    const words = split(row)
    const places = words.map(word => length(word, context))
    const color = words.find((_word, at) => places[at] === undefined)
    if (color === undefined) return []
    const stated = places.filter(place => place !== undefined)
    return stated.length === 0 ? [{ color, at: undefined }] : stated.map(at => ({ color, at }))
  })
  return { angle, stops }
}

/** Fill in the places a gradient leaves out: the ends, and what lies between two stated ones in even steps. */
export function placed(stops: readonly GradientStop[]): readonly { readonly color: string; readonly at: Length }[] {
  const at = stops.map((stop, index) => stop.at ?? (index === 0 ? { px: 0, pct: 0 } : index === stops.length - 1 ? { px: 0, pct: 100 } : undefined))
  return stops.map((stop, index) => {
    const own = at[index]
    if (own !== undefined) return { color: stop.color, at: own }
    let before = index
    while (at[before] === undefined) before--
    let after = index
    while (at[after] === undefined) after++
    const part = (index - before) / (after - before)
    const from = at[before] as Length
    const to = at[after] as Length
    return { color: stop.color, at: { px: from.px + (to.px - from.px) * part, pct: from.pct + (to.pct - from.pct) * part } }
  })
}

/**
 * CSS mixes a gradient's colours with their alpha applied, so `transparent` is its neighbour's colour at no strength;
 * React Native mixes the channels apart, which turns it into black on the way.
 */
export function clearStops(image: string): string {
  return !image.includes('transparent') && !/,\s*0\)/u.test(image) ? image : split(image, ',').map((layer) => {
    const head = /^\s*((?:repeating-)?(?:linear|radial)-gradient)\(([\s\S]*)\)\s*$/u.exec(layer)
    if (head === null) return layer
    const rows = split(head[2] ?? '', ',')
    const inkAt = (row: string): { words: string[]; at: number; ink: Ink } | undefined => {
      const words = split(row)
      const at = words.findIndex(word => inkOf(word) !== undefined && !/^-?[\d.]/u.test(word))
      return at < 0 ? undefined : { words, at, ink: inkOf(words[at] as string) as Ink }
    }
    const stops = rows.map(inkAt)
    return `${head[1] ?? ''}(${rows.flatMap((row, index) => {
      const stop = stops[index]
      if (stop === undefined || stop.ink[3] !== 0) return [row]
      const near = [stops.slice(0, index).findLast(other => other !== undefined), stops.slice(index + 1).find(other => other !== undefined)].filter(other => other !== undefined && other.ink[3] !== 0)
      const placed = stop.words.length > 1
      return (placed ? near : near.slice(0, 1)).map(other => stop.words.map((word, at) => at === stop.at ? inkText([other?.ink[0] ?? 0, other?.ink[1] ?? 0, other?.ink[2] ?? 0, 0]) : word).join(' '))
        .concat(near.length === 0 ? [row] : [])
    }).join(', ')})`
  }).join(', ')
}

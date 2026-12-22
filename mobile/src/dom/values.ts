/** CSS value text: splitting, `var()` substitution, and lengths including `calc()`, `min()`, `max()` and `clamp()`. */

import { getEnv } from './env'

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

export interface LengthContext { readonly em: number; readonly lineHeight?: number }

const TOKEN = /\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)|\s*([a-z-]+)\(|\s*([()+*/,-])/iyu

/** Parse one length or math expression; undefined for keywords and unsupported units. */
export function length(text: string, context: LengthContext): Length | undefined {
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
      const width = getEnv().width
      const size = (n: Length): number => n.px + n.pct * width / 100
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
      if (right === undefined) return undefined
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
    case 'ch': case 'ex': return { px: value * context.em * 0.5, pct: 0 }
    case 'vw': case 'dvw': case 'svw': case 'lvw': case 'cqw': case 'cqi': return { px: value * env.width / 100, pct: 0 }
    case 'vh': case 'dvh': case 'svh': case 'lvh': case 'cqh': case 'cqb': return { px: value * env.height / 100, pct: 0 }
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

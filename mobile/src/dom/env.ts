/** The window facts CSS lengths and media queries resolve against, and the change signal that restyles the tree. */

import { canBlur, canHaze } from '../../modules/motion'
import { Appearance, Dimensions } from 'react-native'
import { initialWindowMetrics } from 'react-native-safe-area-context'

export interface StyleEnv {
  readonly width: number
  readonly height: number
  readonly insets: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }
  readonly reducedMotion: boolean
  readonly dark: boolean
  /** Root font size in px, which every `rem` follows. */
  readonly rem: number
  /** What a line's height is lowered by, too little to see; see {@link lowered}. */
  readonly lowered: number
}

/**
 * React Native keeps the measured size of a text and does not notice that a folded phone's other screen has another
 * density, where the same text can need a fraction more. A line height of its own for each density measures it again.
 */
const densities: number[] = []
function lowered(): number {
  const { scale } = Dimensions.get('window')
  if (!densities.includes(scale)) densities.push(scale)
  return densities.indexOf(scale) / 100
}

const { width, height } = Dimensions.get('window')
let env: StyleEnv = {
  width, height, insets: initialWindowMetrics?.insets ?? { top: 0, right: 0, bottom: 0, left: 0 },
  reducedMotion: false, dark: Appearance.getColorScheme() === 'dark', rem: 16, lowered: lowered(),
}
let version = 0
let matchEpoch = 0
const listeners = new Set<() => void>()

export function getEnv(): StyleEnv { return env }
export function styleVersion(): number { return version }
/** Changes when a rule may start or stop matching: a media fact or the sheet set moved, not a value. */
export function matchVersion(): number { return matchEpoch }
export function invalidateMatches(): void { matchEpoch++; invalidateStyles() }

/** Restyle everything: the window, a theme attribute on the document, or the sheet set changed. */
export function invalidateStyles(): void {
  version++
  tell()
}
function tell(): void { for (const listener of [...listeners]) listener() }

export function subscribeStyles(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Follow the document's root font size. The caller already restyles, so nothing is signalled. */
export function setRem(rem: number): void { if (rem !== env.rem) env = { ...env, rem } }

/** The window without a keyboard, and how much of its foot the keyboard takes. */
let whole = { height: env.height, insets: env.insets }
let keyboard = 0

/** @returns the window's height in points, whether or not a keyboard covers its foot. */
export function wholeHeight(): number { return whole.height }

/**
 * End the page above the keyboard, as `interactive-widget=resizes-content` does on the web. The inset at its foot lies
 * behind the keyboard, so nothing that adds the inset to its own room moves once more when the keyboard is at rest.
 */
export function coverFoot(points: number): void {
  if (points === keyboard) return
  keyboard = points
  updateEnv({})
}

/** Replace the changed window facts; an unchanged set is ignored. */
export function updateEnv(next: Partial<StyleEnv>): void {
  const before = { env, whole: whole.height }
  whole = { height: next.height ?? whole.height, insets: next.insets ?? whole.insets }
  const merged = { ...env, ...next, height: whole.height - Math.max(0, keyboard - whole.insets.bottom), insets: whole.insets, lowered: lowered() }
  const turnsDark = merged.dark !== env.dark
  const same = (Object.keys(merged) as (keyof StyleEnv)[]).every(key => key === 'dark' || (key === 'insets'
    ? (['top', 'right', 'bottom', 'left'] as const).every(side => merged.insets[side] === env.insets[side])
    : merged[key] === env[key]))
  if (same && !turnsDark) return
  env = merged
  // The phone's own mode is a matter for the rules that ask about it: where none does, only a page's own question
  // about it, as the theme's, is answered anew.
  const turned = turnsDark && rulesTurned('prefers-color-scheme')
  if (same && !turned) { tell(); return }
  // A keyboard changes the page's height alone, which hardly any rule asks about: the others need no matching again.
  const moved = env.width !== before.env.width || whole.height !== before.whole || turned || env.reducedMotion !== before.env.reducedMotion
  if (moved || (env.height !== before.env.height && rulesTurned('-height'))) matchEpoch++
  invalidateStyles()
}

/** Evaluate a media query list against the current window of a touch device. */
export function matchesMedia(query: string): boolean { return splitTop(query.toLowerCase(), /^,/u).some(part => evaluate(part.trim())) }
/** The same for a rule of a style sheet: its answer is remembered where it can turn without the window's width. */
export function ruleApplies(query: string): boolean {
  const result = matchesMedia(query)
  if (query.includes('-height') || query.includes('prefers-color-scheme')) ruleAnswers.set(query, result)
  return result
}
/** The queries of rules about the page's height and the phone's mode asked so far, with their last answers. */
const ruleAnswers = new Map<string, boolean>()
/** @returns whether any of them that names a feature has another answer now. Asks them all, so that each answer kept is of this window. */
function rulesTurned(feature: string): boolean { return [...ruleAnswers].filter(([query, before]) => query.includes(feature) && ruleApplies(query) !== before).length > 0 }

function splitTop(text: string, separator: RegExp): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (depth === 0) {
      const match = separator.exec(text.slice(i))
      if (match !== null) {
        out.push(text.slice(from, i))
        i += match[0].length - 1
        from = i + 1
      }
    }
  }
  out.push(text.slice(from))
  return out
}

function evaluate(condition: string): boolean {
  const text = condition.trim()
  if (text.startsWith('not ') || text.startsWith('not(')) return !evaluate(text.slice(3))
  const any = splitTop(text, /^\bor\b/u)
  if (any.length > 1) return any.some(evaluate)
  const all = splitTop(text, /^\band\b/u)
  if (all.length > 1) return all.every(evaluate)
  if (text.startsWith('(') && text.endsWith(')')) {
    const inner = text.slice(1, -1).trim()
    if (inner.startsWith('(') || inner.startsWith('not')) return evaluate(inner)
    return feature(inner)
  }
  return text === 'screen' || text === 'all' || text === 'only screen' || text === ''
}

/** @returns whether the window is a phone's, turned sideways. */
export function isSideways(width: number, height: number): boolean { return width > height && height <= 500 }

/** The width a layout is chosen by. A phone turned sideways keeps the phone's: the web names such a window (`max-height: 500px`) in part of its rules only. */
function layoutWidth(): number { return isSideways(env.width, whole.height) ? whole.height : env.width }

function feature(text: string): boolean {
  const [name = '', raw = ''] = text.split(':').map(part => part.trim())
  const px = Number.parseFloat(raw) * (raw.endsWith('em') ? 16 : 1)
  switch (name) {
    case 'max-width': return layoutWidth() <= px
    case 'min-width': return layoutWidth() >= px
    case 'max-height': return env.height <= px
    case 'min-height': return env.height >= px
    case 'orientation': return raw === (env.width > whole.height ? 'landscape' : 'portrait')
    case 'pointer': case 'any-pointer': return raw === 'coarse'
    case 'hover': case 'any-hover': return raw === 'none'
    case 'prefers-color-scheme': return raw === (env.dark ? 'dark' : 'light')
    // `gpu`: what lies under a scrim blurs itself, in place of a backdrop blur over it. `system`: the blur over it can fade.
    case 'content-blur': return (raw === 'gpu' && canBlur) || (raw === 'system' && canHaze)
    case 'prefers-reduced-motion': return raw === (env.reducedMotion ? 'reduce' : 'no-preference')
    default: return false
  }
}

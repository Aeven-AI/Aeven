/**
 * Reads CSS transforms and timing functions into the values the native motion module moves views by.
 *
 * Transform, opacity and blur never reach React Native's styles once a box animates one of them: the module sets them on
 * the view itself, where the GPU applies them without layout or drawing.
 */

import { canBlur, canSoften, type Curve, type Place, type Play, type Timing } from '../../modules/motion'
import { length, split } from './values'

/** The motion a box's CSS states, besides the values themselves. */
export interface Driven {
  readonly placing?: Timing
  readonly fading?: Timing
  readonly softening?: Timing
  /** How the blur of what lies behind the box changes; only the system's blur on iOS follows it. */
  readonly hazing?: Timing
  readonly plays?: readonly Play[]
  /** Tells one list of animations from another: a changed list starts anew. */
  readonly key: string
}

/** The values a box rests at. */
export interface Pose {
  readonly place: Place
  readonly opacity: number
  readonly blur: number
  readonly origin?: readonly number[]
  readonly key: string
}

const cssEasing: Readonly<Record<string, string>> = {
  ease: 'cubic-bezier(0.25,0.1,0.25,1)', 'ease-in': 'cubic-bezier(0.42,0,1,1)', 'ease-out': 'cubic-bezier(0,0,0.58,1)', 'ease-in-out': 'cubic-bezier(0.42,0,0.58,1)',
}
const POINTS = 64

/**
 * Milliseconds in a CSS time.
 * @param text - the time, in seconds or milliseconds, or a `calc()` of them.
 * @returns its length; 0 for anything else.
 */
export function milliseconds(text: string | undefined): number {
  if (text?.startsWith('calc(') === true) return length(text.replace(/([\d.]+)(m?)s\b/gu, (_time, value: string, milli: string) => `${String(Number(value) * (milli === '' ? 1000 : 1))}px`), { em: 0 })?.px ?? 0
  const value = Number.parseFloat(text ?? '')
  return Number.isFinite(value) ? value * ((text ?? '').trim().endsWith('ms') ? 1 : 1000) : 0
}

/**
 * Read a CSS timing function.
 * @param value - the function, such as `ease`, `cubic-bezier()`, `linear()` or `steps()`.
 * @returns the curve; undefined for a straight line.
 */
export function curveOf(value: string): Curve | undefined {
  const text = cssEasing[value] ?? value
  const [, name, inside = ''] = /^([a-z-]+)\((.*)\)$/u.exec(text) ?? []
  if (name === 'cubic-bezier') return { bezier: inside.split(',').map(Number) }
  if (name === 'steps') return { steps: Number.parseInt(inside, 10) || 1 }
  if (name !== 'linear') return undefined
  const stops = split(inside, ',').flatMap((stop) => {
    const [output = '0', ...at] = split(stop)
    return at.length === 0 ? [{ output: Number(output), at: undefined as number | undefined }] : at.map(place => ({ output: Number(output), at: Number.parseFloat(place) / 100 }))
  })
  if (stops.length < 2) return undefined
  if (stops.every(stop => stop.at === undefined)) return { points: stops.map(stop => stop.output) }
  // Stops with places of their own: fill in the missing ones between their neighbours and sample evenly.
  const places = stops.map((stop, index) => stop.at ?? (index === 0 ? 0 : index === stops.length - 1 ? 1 : undefined))
  for (let index = 1; index < places.length; index += 1) {
    if (places[index] !== undefined) continue
    let next = index
    while (places[next] === undefined) next += 1
    const from = places[index - 1] as number
    places[index] = from + ((places[next] as number) - from) / (next - index + 1)
  }
  return { points: Array.from({ length: POINTS + 1 }, (_, step) => {
    const share = step / POINTS
    const next = places.findIndex(place => (place as number) > share)
    if (next < 0) return stops.at(-1)?.output ?? 1
    if (next === 0) return stops[0]?.output ?? 0
    const from = places[next - 1] as number
    const start = stops[next - 1]?.output ?? 0
    return start + ((stops[next]?.output ?? 1) - start) * (share - from) / ((places[next] as number) - from)
  }) }
}

function degrees(text: string): number {
  const value = Number.parseFloat(text) || 0
  return text.endsWith('turn') ? value * 360 : text.endsWith('grad') ? value * 0.9 : text.endsWith('rad') ? value * 180 / Math.PI : value
}

/**
 * Put a list of transforms together.
 * @param steps - transforms in React Native's form, in CSS order.
 * @returns the place they amount to; undefined when one of them leaves the plane or skews.
 */
export function placeOf(steps: readonly Record<string, unknown>[]): Place | undefined {
  let [xPart, x, yPart, y, scaleX, scaleY, rotate] = [0, 0, 0, 0, 1, 1, 0]
  for (const step of steps) {
    for (const [name, value] of Object.entries(step)) {
      const amount = typeof value === 'number' ? value : Number.parseFloat(String(value))
      if (name === 'translateX' || name === 'translateY') {
        // A translation after a rotation or scale moves along the turned and scaled axes.
        const cos = Math.cos(rotate * Math.PI / 180)
        const sin = Math.sin(rotate * Math.PI / 180)
        const part = typeof value === 'string' && value.endsWith('%')
        const along = amount * (name === 'translateX' ? scaleX : scaleY)
        const dx = name === 'translateX' ? along * cos : -along * sin
        const dy = name === 'translateX' ? along * sin : along * cos
        if (part) { xPart += dx / 100; yPart += dy / 100 } else { x += dx; y += dy }
      } else if (name === 'scale') { scaleX *= amount; scaleY *= amount }
      else if (name === 'scaleX') scaleX *= amount
      else if (name === 'scaleY') scaleY *= amount
      else if (name === 'rotate') rotate += degrees(String(value))
      else return undefined
    }
  }
  return { xPart, x, yPart, y, scaleX, scaleY, rotate }
}

const SIDES: Readonly<Record<string, number>> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 }
function originOf(text: string): readonly number[] {
  let [across = 'center', down = 'center'] = split(text)
  if (/^(?:top|bottom)$/u.test(across) || /^(?:left|right)$/u.test(down)) [across, down] = [down, across]
  const side = (word: string): readonly [number, number] => SIDES[word] !== undefined ? [SIDES[word], 0] : word.endsWith('%') ? [Number.parseFloat(word) / 100, 0] : [0, Number.parseFloat(word) || 0]
  return [...side(across), ...side(down)]
}

const poses = new WeakMap<object, Pose | null>()
/**
 * The values a box's own style rests at.
 * @param style - its computed style.
 * @returns the values; undefined when the module cannot show its transform.
 */
export function poseOf(style: { readonly box: Readonly<Record<string, unknown>>; readonly css: Readonly<Record<string, string>> }): Pose | undefined {
  const known = poses.get(style)
  if (known !== undefined) return known ?? undefined
  const place = placeOf((style.box['transform'] ?? []) as Record<string, unknown>[])
  if (place === undefined) { poses.set(style, null); return undefined }
  const origin = style.box['transformOrigin']
  const pose = {
    place, opacity: typeof style.box['opacity'] === 'number' ? style.box['opacity'] : 1, blur: blurOf(style.css) ?? 0,
    ...typeof origin === 'string' ? { origin: originOf(origin) } : {},
  }
  const kept = { ...pose, key: JSON.stringify(pose) }
  poses.set(style, kept)
  return kept
}

/** The deviation of a `filter` that only blurs, where the module can draw it. */
function blurOf(css: Readonly<Record<string, string>>): number | undefined {
  const blur = canBlur || canSoften ? /^blur\(([\d.]*)(?:px)?\)$/u.exec(css['filter'] ?? '') : null
  return blur === null ? undefined : Number(blur[1])
}

const restingShown = new WeakMap<object, object>()
const restingHidden = new WeakMap<object, object>()
/**
 * A box's style without the values the module sets.
 * @param style - its computed style.
 * @param box - the part of it to clean.
 * @param hidden - whether the box is mounted clear, for the native side to fade in. This never changes afterwards, so
 *   React Native does not set the opacity again.
 * @returns the style for React Native.
 */
export function withoutPose<Box extends object>(style: { readonly css: Readonly<Record<string, string>> }, box: Box, hidden = false): Box {
  const resting = hidden ? restingHidden : restingShown
  const known = resting.get(box)
  if (known !== undefined) return known as Box
  const { transform: _transform, transformOrigin: _origin, opacity: _opacity, ...rest } = box as Record<string, unknown>
  if (blurOf(style.css) !== undefined) delete rest['filter']
  if (hidden) rest['opacity'] = 0
  resting.set(box, rest)
  return rest as Box
}

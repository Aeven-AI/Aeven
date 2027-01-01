/**
 * Fades runs of text in, word by word, as a reply streams.
 *
 * A word inside a paragraph is a span of one native text, not a view, so no view animation reaches it. The motion module
 * fades it: Android draws the word's strength on every frame, iOS fades a mask over the paragraph. Where neither can, one
 * clock steps every fading word together: a tick changes only the words that reached their next step, in one commit, and
 * their colour leaves the paragraph's measured layout alone.
 *
 * A word that stands in full is plain text again where nothing sets it apart. Each run of a paragraph costs its layout
 * time, on Android with the square of their number, and a reply lays its paragraph out with every piece that arrives.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode, type Ref } from 'react'
import { Platform, Text } from 'react-native'
// @ts-expect-error -- React Native ships no types for this module
import TextEffect from 'react-native/Libraries/Text/TextEffectNativeComponent'
import { canInk, inkView } from '../../modules/motion'
import type { Computed } from './computed'
import { faint } from './values'

/** Android's effect on a run of text; React Native has none on iOS. */
const NativeTextEffect = Platform.OS === 'android' ? TextEffect as ComponentType<{ effectName: string; effectProps: object; children: ReactNode }> : undefined
const STEPS = 20
const running = new Map<object, (now: number) => boolean>()
let frame: number | undefined
let last = 0

function tick(now: number): void {
  frame = undefined
  // Opacity moves in steps of 1/20 s for a one-second fade; between them there is nothing to draw.
  if (now - last >= 32) {
    last = now
    for (const [key, step] of running) if (step(now)) running.delete(key)
  }
  if (running.size > 0) frame = requestAnimationFrame(tick)
}

/** Timing of a one-shot opacity fade, or undefined when the style animates anything else. */
export function fadeOf(style: Computed): { readonly duration: number; readonly delay: number } | undefined {
  const play = style.driven?.plays?.length === 1 ? style.driven.plays[0] : undefined
  if (play === undefined || play.count < 0 || play.frames.some(frame => frame.place !== undefined) || (play.frames[0]?.opacity ?? 1) > 0) return undefined
  return { duration: play.timing.ms, delay: play.timing.delayMs }
}

interface Fading { readonly fade: { readonly duration: number; readonly delay: number }; /** Whether the run looks and acts like the text around it, and so can join it. */ readonly plain: boolean; readonly style: { readonly color?: unknown; readonly backgroundColor?: unknown }; readonly children?: ReactNode; readonly ref?: Ref<Text> }

/** Words that wait to become plain text, and when each stands in full. */
const standing = new Map<() => void, number>()
/** So many at once: each time lays the paragraph out again. */
const TOGETHER = 24
/** The native fade starts a little after the word's first commit. */
const LATE_MS = 100
let waking: ReturnType<typeof setTimeout> | undefined

/** Have a word join the text around it some time after its fade: with others, or as the last. */
function joinAfter(ms: number, join: () => void): () => void {
  standing.set(join, performance.now() + ms + LATE_MS)
  waking ??= setTimeout(joinAll, ms + LATE_MS)
  return () => { standing.delete(join) }
}
function joinAll(): void {
  waking = undefined
  const now = performance.now()
  const ready = [...standing].filter(([, at]) => at <= now).map(([join]) => join)
  if (ready.length >= TOGETHER || ready.length === standing.size) for (const join of ready) { standing.delete(join); join() }
  if (standing.size === 0) return
  // The word that makes the group full, or the last one.
  const times = [...standing.values()].sort((a, b) => a - b)
  waking = setTimeout(joinAll, Math.max((times[TOGETHER - 1] ?? times.at(-1) ?? now) - now, 16))
}

/** A run of text that arrives transparent and becomes opaque. */
export const FadingRun: (props: Fading) => ReactNode = canInk ? props => NativeTextEffect === undefined && props.style.backgroundColor !== undefined ? <SteppedRun {...props} /> : <InkedRun {...props} /> : SteppedRun
/** A colour nobody sees that holds a word's number: iOS keeps it with the text, where the module finds the word by it. */
const numbered = (id: number): string => `rgba(${id >> 16 & 255},${id >> 8 & 255},${id & 255},0)`

let words = 0
/** The native side fades the run as it draws the paragraph; it only has to know the run is new, and which paragraph to draw. */
function InkedRun({ fade, plain, style, children, ref, ...rest }: Fading): ReactNode {
  const [effect] = useState(() => ({ id: ++words, ms: Math.max(fade.duration, 1), delay: fade.delay }))
  const text = useRef<Text | null>(null)
  const [stands, setStands] = useState(false)
  useEffect(() => plain && !stands ? joinAfter(Math.max(fade.duration + fade.delay, 0), () => { setStands(true) }) : undefined
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fade runs once, from the word's arrival
  , [plain, stands])
  useLayoutEffect(() => {
    if (fade.duration <= 0) return
    let node = text.current as unknown as { nodeName: string; parentNode: unknown; __nativeTag: number } | null
    while (node !== null && node.nodeName !== 'RN:Paragraph') node = node.parentNode as typeof node
    if (node !== null) inkView(node.__nativeTag, effect)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fade runs once, from the word's arrival
  }, [])
  const merged = useMergedRefs(text, ref)
  if (stands && plain) return children
  if (NativeTextEffect === undefined) return <Text ref={merged as never} {...rest} style={[style, { backgroundColor: numbered(effect.id) }] as never}>{children}</Text>
  return <NativeTextEffect effectName="aevenInk" effectProps={effect}><Text ref={merged as never} {...rest} style={style as never}>{children}</Text></NativeTextEffect>
}

function useMergedRefs(own: { current: Text | null }, given: Ref<Text> | undefined): (value: Text | null) => void {
  const latest = useRef(given)
  latest.current = given
  return useCallback((value) => {
    own.current = value
    if (typeof latest.current === 'function') latest.current(value)
    else if (latest.current) latest.current.current = value
  }, [own])
}

/** Where the native side has no such effect, the run's colour goes up in steps. */
function SteppedRun({ fade, plain: _plain, style, children, ref, ...rest }: Fading): ReactNode {
  const [step, setStep] = useState(() => fade.duration <= 0 || -fade.delay >= fade.duration ? STEPS : 0)
  useEffect(() => {
    if (fade.duration <= 0) return
    const key = {}
    let start: number | undefined
    let shown = -1
    running.set(key, (now) => {
      start ??= now
      const next = Math.max(0, Math.min(STEPS, Math.floor((now - start - fade.delay) / fade.duration * STEPS)))
      if (next !== shown) { shown = next; setStep(next) }
      return next === STEPS
    })
    frame ??= requestAnimationFrame(tick)
    return () => { running.delete(key) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fade runs once, from the word's arrival
  }, [])
  return <Text ref={ref as never} {...rest} style={[style, step === STEPS || typeof style.color !== 'string' ? null : { color: faint(style.color, step / STEPS) }] as never}>{children}</Text>
}

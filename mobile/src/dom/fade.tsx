/**
 * Fades runs of text in, word by word, as a reply streams.
 *
 * A word inside a paragraph is a span of one native text, not a view, so no view animation reaches it. One clock steps
 * every fading word together: a tick changes only the words that reached their next step, in one commit, and opacity
 * leaves the paragraph's measured layout alone.
 */

import { useEffect, useState, type ReactNode, type Ref } from 'react'
import { Text } from 'react-native'
import type { Computed } from './computed'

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
  const { animationName: frames, animationIterationCount: count, animationDuration, animationDelay } = style.box as Record<string, unknown>
  const only = Array.isArray(frames) && frames.length === 1 ? frames[0] as Record<string, Record<string, unknown>> : undefined
  if (only === undefined || (Array.isArray(count) && String(count[0]) === 'infinite')) return undefined
  const from = only['from'] ?? only['0%']
  if (from?.['opacity'] === undefined || Object.keys(from).length !== 1) return undefined
  const ms = (value: unknown): number => { const text = String(Array.isArray(value) ? value[0] : value ?? '0s'); return Number.parseFloat(text) * (text.endsWith('ms') ? 1 : 1000) || 0 }
  return { duration: ms(animationDuration), delay: ms(animationDelay) }
}

/** A run of text that arrives transparent and becomes opaque. */
export function FadingRun({ fade, style, children, ref, ...rest }: { fade: { readonly duration: number; readonly delay: number }; style: object; children?: ReactNode; ref?: Ref<Text> }): ReactNode {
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
  return <Text ref={ref as never} {...rest} style={[style, step === STEPS ? null : { opacity: step / STEPS }]}>{children}</Text>
}

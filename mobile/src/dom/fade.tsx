/**
 * Fades runs of text in, word by word, as a reply streams.
 *
 * A word inside a paragraph is a span of one native text, not a view, so no view animation reaches it. One clock steps
 * every fading word together: a tick changes only the words that reached their next step, in one commit, and their
 * colour leaves the paragraph's measured layout alone. An `opacity` of the span would do nothing on Android, where the
 * span's own colour resets it.
 */

import { useEffect, useState, type ReactNode, type Ref } from 'react'
import { Text } from 'react-native'
import type { Computed } from './computed'
import { faint } from './values'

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

/** A run of text that arrives transparent and becomes opaque. */
export function FadingRun({ fade, style, children, ref, ...rest }: { fade: { readonly duration: number; readonly delay: number }; style: { readonly color?: unknown }; children?: ReactNode; ref?: Ref<Text> }): ReactNode {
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

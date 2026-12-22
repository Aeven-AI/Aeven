/**
 * The settings sheet's springs: critically damped, sampled as CSS easings.
 * @module @aeven/client-ui-settings-general/sheetSpring
 */

/** Spring response, in seconds, of the sheet rising. */
export const OPEN_RESPONSE = 0.46

/** Spring response, in seconds, of the sheet leaving. */
export const CLOSE_RESPONSE = 0.38

/** Spring response, in seconds, of the sheet springing back after a drag. */
export const SETTLE_RESPONSE = 0.4

/** Points sampled along a spring for its `linear()` easing. */
const EASING_POINTS = 48

/** Distance from rest, in pixels, at which a spring counts as settled. */
const REST_PIXELS = 0.5

/** Longest spring, in seconds. */
const MAX_SPRING_SECONDS = 1

/** A timing for one animation: its duration in milliseconds and a CSS easing. */
export interface Curve {
  readonly duration: number
  readonly easing: string
}

/**
 * Sample a critically damped spring as a CSS `linear()` easing.
 * @param distance - pixels the spring travels, which decide when it counts as settled.
 * @param velocity - starting speed toward the target, in pixels per millisecond; negative moves away first.
 * @param response - the spring's response in seconds: the period it would oscillate at undamped.
 * @returns the spring's duration and easing.
 */
export function springCurve(distance: number, velocity: number, response: number): Curve {
  const span = Math.max(distance, 1)
  const omega = (2 * Math.PI) / response
  // Progress runs from 0 to 1; its starting speed is the finger's speed over the distance, in progress per second.
  const speed = (velocity * 1000) / span
  const offset = (t: number): number => (-1 + (speed - omega) * t) * Math.exp(-omega * t)
  let seconds = 1 / 60
  while (seconds < MAX_SPRING_SECONDS && Math.abs(offset(seconds)) * span > REST_PIXELS) seconds += 1 / 240
  const points: string[] = []
  for (let index = 0; index <= EASING_POINTS; index += 1) {
    const progress = index === EASING_POINTS ? 1 : 1 + offset((seconds * index) / EASING_POINTS)
    points.push(String(Math.round(progress * 10_000) / 10_000))
  }
  return { duration: Math.round(seconds * 1000), easing: `linear(${points.join(', ')})` }
}

/**
 * Give the sheet's stylesheet animations a timing.
 * @param sheet - the sheet element.
 * @param curve - the timing.
 */
export function applyCurve(sheet: HTMLElement, curve: Curve): void {
  sheet.style.setProperty('--avn-settings-sheet-duration', `${curve.duration}ms`)
  sheet.style.setProperty('--avn-settings-sheet-ease', curve.easing)
}

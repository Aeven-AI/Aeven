/**
 * The settings panel's motion while it stands as a full-screen sheet on a narrow viewport, after the iOS sheet.
 *
 * The sheet rises from the bottom edge on a critically damped spring; the page behind it stays as it is. A finger
 * that moves down from anywhere on the sheet carries it along; a finger that starts in a region that can still scroll
 * up scrolls that region instead, and a drag brought back up past rest stretches against a rubber band. On release
 * the sheet closes when the place a flick of that speed would come to rest lies past half its height, and otherwise
 * springs back. Both motions continue at the finger's speed: the stylesheet's animations (SettingsRoot.module.css)
 * take their duration and easing from `--avn-settings-sheet-duration` and `--avn-settings-sheet-ease` on the sheet,
 * which this module sets from a spring started at the release velocity.
 * @module @aeven/client-ui-settings-general/sheetMotion
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/** The viewports on which the panel is a sheet; the same width the stylesheet regrids at. */
const SHEET_MEDIA = '(max-width: 768px)'

/** Finger travel, in pixels, before the gesture is read as a drag or as something else. */
const SLOP = 6

/** UIScrollView's normal deceleration rate per millisecond, which projects where a flick comes to rest. */
const DECELERATION = 0.998

/** How far back in time, in milliseconds, the release speed is measured over. */
const VELOCITY_WINDOW_MS = 100

/** A finger resting this long, in milliseconds, before it lifts releases the sheet at rest. */
const STALE_MS = 60

/** Spring response, in seconds, of the sheet rising. */
const OPEN_RESPONSE = 0.46

/** Spring response, in seconds, of the sheet leaving. */
const CLOSE_RESPONSE = 0.38

/** Spring response, in seconds, of the sheet springing back after a drag. */
const SETTLE_RESPONSE = 0.4

/** Reach, in pixels, of the rubber band a drag back up past rest stretches. */
const RUBBER_BAND = 64

/** Points sampled along a spring for its `linear()` easing. */
const EASING_POINTS = 48

/** Distance from rest, in pixels, at which a spring counts as settled. */
const REST_PIXELS = 0.5

/** Longest spring, in seconds. */
const MAX_SPRING_SECONDS = 1

/** A timing for one animation: its duration in milliseconds and a CSS easing. */
interface Curve {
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
function springCurve(distance: number, velocity: number, response: number): Curve {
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
function applyCurve(sheet: HTMLElement, curve: Curve): void {
  sheet.style.setProperty('--avn-settings-sheet-duration', `${curve.duration}ms`)
  sheet.style.setProperty('--avn-settings-sheet-ease', curve.easing)
}

/**
 * Whether an element between the touched node and the sheet can still scroll up,
 * so a downward move belongs to that element.
 * @param target - the touched node.
 * @param sheet - the sheet element, where the walk stops.
 * @returns true when some scroller on the way is scrolled down from its top.
 */
function scrolledDown(target: EventTarget | null, sheet: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node !== null && node !== sheet; node = node.parentElement) {
    if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return true
  }
  return false
}

/**
 * The vertical part of an element's current `translate`, in pixels.
 * @param element - the element.
 * @returns its vertical translation; 0 when it has none.
 */
function translateY(element: HTMLElement): number {
  const parts = getComputedStyle(element).translate.split(' ')
  return parts.length > 1 ? Number.parseFloat(parts[1] ?? '0') || 0 : 0
}

/**
 * Pull a distance past an edge through a rubber band, as an iOS scroll view does.
 * @param distance - the finger's distance past the edge, in pixels.
 * @returns the distance the sheet moves.
 */
function rubberBand(distance: number): number {
  return (1 - 1 / ((distance * 0.55) / RUBBER_BAND + 1)) * RUBBER_BAND
}

/** One finger on the sheet; `origin` is the finger's y where the sheet started following it from `base`. */
interface Touch {
  readonly x: number
  readonly y: number
  mode: 'pending' | 'drag' | 'ignore'
  origin: number
  base: number
  offset: number
  samples: { y: number; time: number }[]
}

/**
 * Give the settings sheet its native motion and let a finger drag it down to close it.
 * @param sheetRef - the panel element.
 * @param shown - whether the panel is mounted as a dialog.
 * @param leaving - whether the panel is playing its leave animation.
 * @param onClose - closes the panel.
 */
export function useSheetMotion(
  sheetRef: RefObject<HTMLElement | null>,
  shown: boolean,
  leaving: boolean,
  onClose: () => void,
): void {
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  // A release that closes the sheet sets the leave's timing from its velocity; the leave keeps it.
  const released = useRef(false)

  // Before the first paint of the open or the leave, so the animations start with their timing.
  useLayoutEffect(() => {
    const sheet = sheetRef.current
    if (!shown || sheet === null) return
    if (!leaving) {
      released.current = false
      applyCurve(sheet, springCurve(window.innerHeight, 0, OPEN_RESPONSE))
    } else if (!released.current) {
      applyCurve(sheet, springCurve(window.innerHeight, 0, CLOSE_RESPONSE))
    }
  }, [shown, leaving, sheetRef])

  // The panel is hidden once its leave ends; the sheet returns to rest for the next opening.
  useLayoutEffect(() => {
    const sheet = sheetRef.current
    if (!shown || sheet === null) return
    return () => {
      for (const property of ['translate', 'transition', '--avn-settings-sheet-duration', '--avn-settings-sheet-ease']) {
        sheet.style.removeProperty(property)
      }
    }
  }, [shown, sheetRef])

  useEffect(() => {
    const sheet = sheetRef.current
    // A runtime without media queries (jsdom) has no sheet layout to drag.
    if (!shown || leaving || sheet === null || typeof window.matchMedia !== 'function') return
    const narrow = window.matchMedia(SHEET_MEDIA)
    let touch: Touch | undefined

    /** Take the sheet from wherever its motion has it, and stop that motion. */
    const grab = (): number => {
      const offset = translateY(sheet)
      for (const animation of sheet.getAnimations()) animation.cancel()
      sheet.style.transition = 'none'
      sheet.style.translate = `0 ${offset}px`
      return offset
    }

    const settled = (event: TransitionEvent): void => {
      if (event.target === sheet && event.propertyName === 'translate') sheet.style.removeProperty('transition')
    }

    const start = (event: TouchEvent): void => {
      const point = event.touches[0]
      if (!narrow.matches || event.touches.length !== 1 || point === undefined) {
        touch = undefined
        return
      }
      touch = { x: point.clientX, y: point.clientY, mode: 'pending', origin: point.clientY, base: 0, offset: 0, samples: [] }
    }

    const move = (event: TouchEvent): void => {
      const point = event.touches[0]
      if (touch === undefined || touch.mode === 'ignore' || point === undefined) return
      if (touch.mode === 'pending') {
        const dx = point.clientX - touch.x
        const dy = point.clientY - touch.y
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return
        if (dy <= Math.abs(dx) || !event.cancelable || scrolledDown(event.target, sheet)) {
          touch.mode = 'ignore'
          return
        }
        touch.mode = 'drag'
        touch.origin = point.clientY
        touch.base = grab()
      }
      event.preventDefault()
      const travel = touch.base + point.clientY - touch.origin
      touch.offset = travel < 0 ? -rubberBand(-travel) : travel
      sheet.style.translate = `0 ${touch.offset}px`
      const now = event.timeStamp
      touch.samples.push({ y: point.clientY, time: now })
      while (touch.samples.length > 2 && now - (touch.samples[0]?.time ?? now) > VELOCITY_WINDOW_MS) touch.samples.shift()
    }

    const end = (event: TouchEvent): void => {
      const finished = touch
      touch = undefined
      if (finished?.mode !== 'drag') return
      const first = finished.samples[0]
      const last = finished.samples[finished.samples.length - 1]
      // Downward speed at release, in pixels per millisecond.
      let velocity = 0
      if (first !== undefined && last !== undefined && last.time > first.time && event.timeStamp - last.time < STALE_MS) {
        velocity = (last.y - first.y) / (last.time - first.time)
      }
      const offset = finished.offset
      const height = sheet.offsetHeight
      const resting = offset + (velocity * DECELERATION) / (1 - DECELERATION)
      if (event.type === 'touchend' && offset > 0 && resting > height / 2) {
        released.current = true
        // The sheet leaves through its stylesheet animation from where the finger left it.
        applyCurve(sheet, springCurve(height - offset, velocity, CLOSE_RESPONSE))
        close.current()
        return
      }
      if (offset === 0) return
      const curve = springCurve(Math.abs(offset), offset > 0 ? -velocity : velocity, SETTLE_RESPONSE)
      sheet.style.transition = `translate ${curve.duration}ms ${curve.easing}`
      sheet.style.removeProperty('translate')
    }

    sheet.addEventListener('touchstart', start, { passive: true })
    sheet.addEventListener('touchmove', move, { passive: false })
    sheet.addEventListener('touchend', end)
    sheet.addEventListener('touchcancel', end)
    sheet.addEventListener('transitionend', settled)
    return () => {
      sheet.removeEventListener('touchstart', start)
      sheet.removeEventListener('touchmove', move)
      sheet.removeEventListener('touchend', end)
      sheet.removeEventListener('touchcancel', end)
      sheet.removeEventListener('transitionend', settled)
    }
  }, [shown, leaving, sheetRef])
}

/** Moves and fades mounted views on the compositor: JavaScript starts a movement and takes no part in it. */

import { requireOptionalNativeModule } from 'expo'

/** One movement of a view to its new place and opacity. */
export interface Move {
  /** Offsets from the view's laid-out place, in points; absent when it keeps its place. */
  readonly x?: number
  readonly y?: number
  readonly placeMs?: number
  readonly placeDelayMs?: number
  /** Control points of the cubic Bézier curve. */
  readonly placeCurve?: readonly number[]
  readonly opacity?: number
  readonly opacityMs?: number
  readonly opacityDelayMs?: number
  readonly opacityCurve?: readonly number[]
  /** Standard deviation of a Gaussian blur over the view's content, in points. */
  readonly blur?: number
  readonly blurMs?: number
  readonly blurCurve?: readonly number[]
}

/** One stop of a mask's gradient. */
export interface MaskStop {
  readonly alpha: number
  /** Place along the gradient: a share of its length plus points. */
  readonly part: number
  readonly points: number
}

/** A linear gradient whose alpha shows or hides a view's picture. */
export interface Mask {
  /** Direction in degrees, 0 to the top and 90 to the right. */
  readonly angle: number
  readonly stops: readonly MaskStop[]
  /** Width of the mask's picture as a share of the view's. */
  readonly size?: number
  /** `mask-position` as a share, at rest and where an endless sweep takes it. */
  readonly from?: number
  readonly to?: number
  readonly sweepMs?: number
  /** Share of the sweep's time after which it waits at its end. */
  readonly until?: number
  readonly curve?: readonly number[]
}

interface Native {
  readonly canBlur: boolean
  move(tag: number, move: Move): void
  mask?(tag: number, mask: Mask | null): void
  scroll?(tag: number, y: number | null, by: number, content: number): void
}
const native = requireOptionalNativeModule<Native>('AevenMotion')

/** Whether this binary holds the module. */
export const canMove = native !== null
/** Whether a view's content can be blurred in place (Android 12 and newer). */
export const canBlur = native?.canBlur === true

/**
 * Take a view from where it is now to where it belongs, replacing a movement under way.
 * @param tag - the view's native tag.
 * @param move - the target; a duration of 0 or none sets it at once.
 */
export function moveView(tag: number, move: Move): void { native?.move(tag, move) }

/**
 * Show a view through a gradient.
 * @param tag - the view's native tag.
 * @param mask - the gradient, or null to show the view whole.
 */
export function maskView(tag: number, mask: Mask | null): void { native?.mask?.(tag, mask) }

/** Whether a scroll can wait for the layout it was computed for. */
export const canSettle = native?.scroll !== undefined

/**
 * Scroll a view once the UI thread has mounted the layout the offset was computed for, before that frame is drawn.
 * @param tag - the scroll view's native tag.
 * @param y - the offset in points, or null to move by `by` from wherever the reader is by then.
 * @param by - the movement in points when `y` is null.
 * @param content - the content's height in points in that layout.
 */
export function scrollView(tag: number, y: number | null, by: number, content: number): void { native?.scroll?.(tag, y, by, content) }

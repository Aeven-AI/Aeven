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

const native = requireOptionalNativeModule<{ readonly canBlur: boolean; move(tag: number, move: Move): void }>('AevenMotion')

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

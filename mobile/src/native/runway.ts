/** How much of the loaded transcript lies above the reader (`ui-chat` `runway.ts`), with the rows nobody has measured yet. */

import type { DomElement } from '../dom/document'
import { unmeasuredHeight } from '../dom/rows'

/**
 * The height above what a scrollport shows.
 * @param scrollport - the transcript's scroller.
 * @returns the height in points.
 */
export function heightAbove(scrollport: HTMLElement): number { return scrollport.scrollTop + unmeasuredHeight(scrollport as unknown as DomElement) }

/** How much of the loaded transcript lies above the reader (`ui-chat` `runway.ts`): every row has its room from the start. */

/**
 * The height above what a scrollport shows.
 * @param scrollport - the transcript's scroller.
 * @returns the height in points.
 */
export function heightAbove(scrollport: HTMLElement): number { return scrollport.scrollTop }

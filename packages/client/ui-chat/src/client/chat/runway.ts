/** How much of the loaded transcript lies above the reader. */

/**
 * The height above what a scrollport shows. A client that gives rows it has not laid out no height, as the native app
 * does, replaces this module to count them.
 * @param scrollport - the transcript's scroller.
 * @returns the height in CSS pixels.
 */
export function heightAbove(scrollport: HTMLElement): number {
  return scrollport.scrollTop
}

/** The colour a card's fade ends in (`ui-artifacts` `ground.ts`), read natively from the picture the card shows. */

import { lowerColour } from '../../modules/motion'
import type { DomElement } from '../dom/document'

/**
 * The average colour of a loaded picture's lower half.
 * @param source - the image element.
 * @param found - called later with the CSS colour; never called when the picture cannot be read.
 */
export function sampleGround(source: HTMLElement, found: (colour: string) => void): void {
  const { picture, native } = source as unknown as DomElement
  const tag = (picture ?? native)?.__nativeTag
  if (tag !== undefined) lowerColour(tag, found)
}

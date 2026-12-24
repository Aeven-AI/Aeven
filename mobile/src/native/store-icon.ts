/** The icon of an app in a store (`ui-sidebar-files` `store-icon.ts`), drawn by the phone's own picture reader. */

import { squarePicture } from '../../modules/motion'
import { createObjectURL, fileAt, revokeObjectURL, type NativeBlob } from '../dom/blob'

/** The width and height of the icon both stores take, in pixels. */
const ICON_SIZE = 1024

/**
 * Cut a picture square and set it on white.
 * @param file - the picture the person chose.
 * @returns the icon, a PNG with nothing transparent; it is to be read before the next one is made.
 */
export async function iconOf(file: Blob): Promise<Blob> {
  const url = createObjectURL(file as unknown as NativeBlob)
  try {
    return fileAt(await squarePicture(url, ICON_SIZE), 'icon.png', 'image/png') as unknown as Blob
  } finally {
    revokeObjectURL(url)
  }
}

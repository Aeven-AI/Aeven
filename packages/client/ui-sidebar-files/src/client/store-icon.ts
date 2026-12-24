/** The icon of an app in a store, made from any picture. */

/** The width and height of the icon both stores take, in pixels. */
const ICON_SIZE = 1024

/**
 * Cut a picture square and set it on white, as both stores take an icon: a PNG with nothing transparent. The native app
 * replaces this module.
 * @param file - the picture the person chose.
 * @returns the icon.
 */
export async function iconOf(file: Blob): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = ICON_SIZE
  canvas.height = ICON_SIZE
  const pen = canvas.getContext('2d')
  if (pen === null) throw new Error('This browser cannot draw the icon.')
  const picture = await createImageBitmap(file)
  pen.fillStyle = '#ffffff'
  pen.fillRect(0, 0, ICON_SIZE, ICON_SIZE)
  const side = Math.min(picture.width, picture.height)
  pen.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, ICON_SIZE, ICON_SIZE)
  picture.close()
  return await new Promise((resolve, reject) => {
    canvas.toBlob((drawn) => { if (drawn === null) reject(new Error('The icon could not be drawn.')); else resolve(drawn) }, 'image/png')
  })
}

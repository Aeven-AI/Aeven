/**
 * The card picture of a vector drawing (SVG).
 * @module @aeven/host-artifact-previews/drawing
 */

/** Share of the card a drawing without a ground of its own fills, so a logo or icon stands clear of the edges. */
const INSET = 0.6

/** Share of the card above its title, in whose middle such a drawing stands. */
const ABOVE_TITLE = 0.8

/** The grounds such a drawing is set on: white, or near-black for one that is itself light. */
const LIGHT_GROUND = { r: 255, g: 255, b: 255 }
const DARK_GROUND = { r: 17, g: 17, b: 17 }

/** Average brightness, of 255, from which a drawing would be lost on white. */
const LIGHT_FROM = 200

/**
 * Draw a vector drawing at the card's size. One that paints its whole area fills the card from its top, as a picture
 * does. A logo or an icon is shown whole on a plain ground, because filling the card would cut it off.
 * @param bytes - the SVG file.
 * @param card - the card's width and height in pixels, and the WebP quality.
 * @returns the WebP picture.
 * @throws when the file is not a drawing the renderer can read.
 */
export async function drawingCard(
  bytes: Uint8Array, card: { readonly width: number; readonly height: number; readonly quality: number },
): Promise<Uint8Array> {
  const { default: sharp } = await import('sharp')
  const { width, height, quality } = card
  const filled = await sharp(bytes).resize(width, height, { fit: 'cover', position: 'top' }).png().toBuffer()
  if ((await sharp(filled).stats()).isOpaque) return new Uint8Array(await sharp(filled).webp({ quality }).toBuffer())
  const whole = await sharp(bytes).resize(Math.round(width * INSET), Math.round(height * INSET), { fit: 'inside' }).png().toBuffer()
  const { width: across, height: down } = await sharp(whole).metadata()
  const ground = await isLight(whole) ? DARK_GROUND : LIGHT_GROUND
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background: ground } })
    .composite([{ input: whole, left: Math.round((width - across) / 2), top: Math.round((height * ABOVE_TITLE - down) / 2) }])
    .webp({ quality }).toBuffer())
}

/** Whether the painted part of a drawing is light on average. */
async function isLight(drawing: Uint8Array): Promise<boolean> {
  const { default: sharp } = await import('sharp')
  const { data } = await sharp(drawing).ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  let light = 0
  let painted = 0
  for (let at = 0; at + 3 < data.length; at += 4) {
    const alpha = data[at + 3] ?? 0
    light += alpha * (0.2126 * (data[at] ?? 0) + 0.7152 * (data[at + 1] ?? 0) + 0.0722 * (data[at + 2] ?? 0))
    painted += alpha
  }
  return painted > 0 && light / painted >= LIGHT_FROM
}

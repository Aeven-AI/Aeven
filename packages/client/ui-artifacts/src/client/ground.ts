/** The colour a card's fade ends in, taken from the card's own picture. */

/** Side of the square a picture is shrunk to before its colours are averaged. */
const SAMPLE_SIDE = 16

/**
 * The average colour of a loaded picture's lower half, where the card's fade ends, so a dark picture fades to dark
 * and a light one to light. The native app replaces this module and answers after the call.
 * @param source - a loaded image or a video showing its first frame.
 * @param found - called with the CSS colour; never called when the picture cannot be read.
 */
export function sampleGround(source: HTMLImageElement | HTMLVideoElement, found: (colour: string) => void): void {
  const canvas = document.createElement('canvas')
  canvas.width = SAMPLE_SIDE
  canvas.height = SAMPLE_SIDE
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context === null) return
  let data: Uint8ClampedArray
  try {
    context.drawImage(source, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE)
    data = context.getImageData(0, SAMPLE_SIDE / 2, SAMPLE_SIDE, SAMPLE_SIDE / 2).data
  } catch {
    // A picture the page may not read, such as one from another origin, keeps the default ground.
    return
  }
  let red = 0
  let green = 0
  let blue = 0
  const pixels = data.length / 4
  for (let index = 0; index < data.length; index += 4) {
    red += data[index] ?? 0
    green += data[index + 1] ?? 0
    blue += data[index + 2] ?? 0
  }
  found(`rgb(${String(Math.round(red / pixels))}, ${String(Math.round(green / pixels))}, ${String(Math.round(blue / pixels))})`)
}

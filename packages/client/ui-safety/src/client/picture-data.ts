/** The bytes of a reported picture, as the report carries them. */

/** Picture types a report may carry. */
const TYPES = /^image\/(?:png|jpeg|webp|gif)$/

/** The largest picture a report carries; one over it is left out, and the report names it by its conversation. */
const MAX_BYTES = 20 * 1024 * 1024

/** Bytes encoded in one step: `String.fromCharCode` takes its bytes as arguments, whose number is limited. */
const STEP = 0x8000

/**
 * Read a picture as a data URL.
 * @param address - where the page shows it from.
 * @returns the data URL, or undefined when it cannot be read or a report cannot carry its type or size.
 */
export async function pictureData(address: string): Promise<string | undefined> {
  try {
    const response = await fetch(address, { credentials: 'include' })
    if (!response.ok) return undefined
    const blob = await response.blob()
    const type = blob.type.split(';')[0] ?? ''
    if (!TYPES.test(type) || blob.size > MAX_BYTES) return undefined
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let at = 0; at < bytes.length; at += STEP) binary += String.fromCharCode(...bytes.subarray(at, at + STEP))
    return `data:${type};base64,${btoa(binary)}`
  } catch {
    // The picture's address no longer answers; the report goes without it.
    return undefined
  }
}

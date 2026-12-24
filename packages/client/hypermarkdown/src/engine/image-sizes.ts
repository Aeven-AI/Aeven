/** Sizes of the image files loaded so far, kept in browser storage: an image takes its room before its bytes are read again. */

import { getItem, setItem } from './runtime.ts'

/** The size of an image file in pixels. */
export interface ImageSize { readonly width: number; readonly height: number }

const STORAGE_KEY = 'hypermarkdown-image-sizes'
/** Sizes kept in browser storage; the one learned longest ago goes first. */
const STORAGE_LIMIT = 1000

/** By {@link keyOf} a URL, the one learned longest ago first. */
let known: Map<string, ImageSize> | undefined
let writing = false

/** Storage outlives a sign-out, so it holds two 32-bit FNV-1a hashes of each URL, the second read backwards, instead of the URL. */
function keyOf(url: string): string {
  let forward = 0x811c9dc5
  let backward = 0x811c9dc5
  for (let at = 0, end = url.length - 1; at <= end; at++) {
    forward = Math.imul(forward ^ url.charCodeAt(at), 0x01000193)
    backward = Math.imul(backward ^ url.charCodeAt(end - at), 0x01000193)
  }
  return (forward >>> 0).toString(36) + (backward >>> 0).toString(36)
}

/** Stored as `[key, width, height]` entries; anything else in the slot counts as empty. */
function read(): Map<string, ImageSize> {
  const sizes = new Map<string, ImageSize>()
  let entries: unknown
  try { entries = JSON.parse(getItem(STORAGE_KEY) ?? '[]') } catch { /* Not JSON: written by something else. */ }
  if (!Array.isArray(entries)) return sizes
  for (const entry of entries as unknown[]) {
    if (!Array.isArray(entry)) continue
    const [key, width, height] = entry as unknown[]
    if (typeof key === 'string' && typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) sizes.set(key, { width, height })
  }
  return sizes
}

/**
 * The size an image had when it was last loaded, in this visit or an earlier one.
 * @param url - the URL the image loads.
 * @returns its size, or undefined when it never loaded here.
 */
export function imageSize(url: string): ImageSize | undefined {
  known ??= read()
  return known.get(keyOf(url))
}

/**
 * Remember the size of a loaded image. Images loaded together are stored with one write.
 * @param url - the URL the image loaded.
 * @param size - the size of its file.
 */
export function keepImageSize(url: string, size: ImageSize): void {
  known ??= read()
  const key = keyOf(url)
  const before = known.get(key)
  if (before?.width === size.width && before.height === size.height) return
  known.delete(key)
  known.set(key, size)
  for (const oldest of known.keys()) {
    if (known.size <= STORAGE_LIMIT) break
    known.delete(oldest)
  }
  // An address made for this visit names nothing in the next one.
  if (writing || url.startsWith('blob:')) return
  writing = true
  setTimeout(() => {
    writing = false
    setItem(STORAGE_KEY, JSON.stringify([...known ?? []].map(([name, { width, height }]) => [name, width, height])))
  }, 1000)
}

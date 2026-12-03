/**
 * The image file one `upload_image` call sends: read from this computer, inside the account's own
 * folders when the connector names any, and checked for type and size before a request is made.
 */

import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, sep } from 'node:path'

/** Content types Ghost's image upload accepts, by file extension. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.svgz': 'image/svg+xml', '.ico': 'image/x-icon',
}

/** An image ready to upload, or the sentence saying why it cannot be. */
export type ImageFile = { kind: 'ready'; bytes: Buffer; type: string; name: string } | { kind: 'refused'; reason: string }

/**
 * Read one image for upload.
 * @param path - the absolute path the model gave.
 * @param readRoots - folders the file must resolve inside; empty allows any file this process can read.
 * @param maxBytes - largest file accepted.
 * @returns the bytes with their content type and file name, or why the file was refused.
 */
export async function readImage(path: string, readRoots: readonly string[], maxBytes: number): Promise<ImageFile> {
  if (!isAbsolute(path)) return { kind: 'refused', reason: 'Give the image\'s absolute path.' }
  const type = IMAGE_TYPES[extname(path).toLowerCase()]
  if (type === undefined) return { kind: 'refused', reason: 'Ghost accepts JPEG, PNG, GIF, WebP, SVG, and ICO images.' }
  let resolved: string
  try {
    resolved = await realpath(path)
  } catch {
    // A missing or unreadable path is reported as such; the model can correct it.
    return { kind: 'refused', reason: `No readable file at ${path}.` }
  }
  if (readRoots.length > 0) {
    const roots = await Promise.all(readRoots.map(root => realpath(root).catch(() => undefined)))
    if (!roots.some(root => root !== undefined && resolved.startsWith(root + sep))) {
      return { kind: 'refused', reason: 'Only files in your own Æven folder can be uploaded.' }
    }
  }
  const info = await stat(resolved)
  if (!info.isFile()) return { kind: 'refused', reason: `${path} is not a file.` }
  if (info.size > maxBytes) return { kind: 'refused', reason: `The image is ${info.size} bytes; the limit is ${maxBytes}.` }
  return { kind: 'ready', bytes: await readFile(resolved), type, name: resolved.slice(resolved.lastIndexOf(sep) + 1) }
}

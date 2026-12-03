/**
 * Embed the audio and video files a bundled composition names by relative path, so the live player, which loads the
 * document as `srcdoc` in an opaque-origin frame, plays the film's music and footage. That frame resolves no relative
 * URL and sends no account cookie, so a file it does not carry inline does not load.
 * @module @aeven/motion/media
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

/** Media types of the audio and video file extensions a browser plays from a `data:` URL. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
}

/** A comment, a raw-text element whose content holds no tags, or a media start tag. */
const TAG = /<!--|<(script|style|textarea|title|xmp)\b|<(audio|video|source)\b/gi
/** The `src` attribute inside one start tag; `data-src` and other names ending in `src` do not match. */
const SRC = /[\s/]src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i

/** One `src` value in the document: where it sits and what it says. */
interface MediaReference {
  readonly start: number
  readonly end: number
  readonly value: string
  /** Whether the value sits inside quotes; an unquoted one is quoted when replaced. */
  readonly quoted: boolean
}

/** {@link inlineMotionMedia} output. */
export interface InlinedMotionMedia {
  /** The document with each embedded file's `src` replaced by a `data:` URL. */
  readonly html: string
  /** Relative paths left as they were because they would pass the byte budget. */
  readonly overBudget: readonly string[]
}

/**
 * The end of the start tag opening at `from`: the first `>` outside a quoted attribute value.
 * @param html - the document.
 * @param from - index of the tag's `<`.
 * @returns index just past the `>`, or the document's length when the tag never closes.
 */
function startTagEnd(html: string, from: number): number {
  let quote: string | undefined
  for (let index = from; index < html.length; index += 1) {
    const char = html[index]
    if (quote !== undefined) {
      if (char === quote) quote = undefined
    } else if (char === '"' || char === '\'') quote = char
    else if (char === '>') return index + 1
  }
  return html.length
}

/**
 * The `src` values of `<audio>`, `<video>`, and `<source>` start tags outside comments and raw-text elements.
 * @param html - the document.
 * @returns each value with its position, in document order.
 */
function mediaReferences(html: string): MediaReference[] {
  const found: MediaReference[] = []
  TAG.lastIndex = 0
  for (let match = TAG.exec(html); match !== null; match = TAG.exec(html)) {
    if (match[0] === '<!--') {
      const close = html.indexOf('-->', match.index + 4)
      TAG.lastIndex = close === -1 ? html.length : close + 3
      continue
    }
    const end = startTagEnd(html, match.index)
    const rawText = match[1]
    if (rawText !== undefined) {
      const closer = new RegExp(`</${rawText}\\b`, 'gi')
      closer.lastIndex = end
      const close = closer.exec(html)
      TAG.lastIndex = close === null ? html.length : close.index
      continue
    }
    TAG.lastIndex = end
    const tag = html.slice(match.index, end)
    const src = SRC.exec(tag)
    if (src === null) continue
    const value = src[1] ?? src[2] ?? src[3] ?? ''
    const valueStart = match.index + src.index + src[0].length - value.length - (src[3] === undefined ? 1 : 0)
    found.push({ start: valueStart, end: valueStart + value.length, value, quoted: src[3] === undefined })
  }
  return found
}

/**
 * The file a relative media reference names inside the composition folder.
 * @param rootReal - the composition folder's real path.
 * @param value - the `src` value.
 * @returns the file's real path and its media type, or undefined for an absolute, remote, or `data:` URL, an
 * unsupported extension, or a path that leaves the folder.
 */
async function localMedia(rootReal: string, value: string): Promise<{ path: string; type: string; fragment: string } | undefined> {
  if (value === '' || value.includes('&') || /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(value)) return undefined
  const hash = value.indexOf('#')
  const fragment = hash === -1 ? '' : value.slice(hash)
  const withoutFragment = hash === -1 ? value : value.slice(0, hash)
  const query = withoutFragment.indexOf('?')
  let relative = query === -1 ? withoutFragment : withoutFragment.slice(0, query)
  try {
    relative = decodeURIComponent(relative)
  } catch {
    // A malformed percent escape names no file; the reference stays as the author wrote it.
    return undefined
  }
  const type = MEDIA_TYPES[extname(relative).toLowerCase()]
  if (type === undefined) return undefined
  let path: string
  try {
    path = await realpath(resolve(rootReal, relative))
  } catch {
    // A missing file stays a relative reference, which the export reports when it renders.
    return undefined
  }
  return path.startsWith(rootReal + sep) ? { path, type, fragment } : undefined
}

/**
 * Replace the relative `src` of each `<audio>`, `<video>`, and `<source>` element in a bundled composition with
 * the file's bytes as a `data:` URL. Only files inside `root` with an audio or video extension qualify, read once
 * each; a reference repeats the file's bytes, and each counts against `maxBytes`. A file that would pass the budget
 * keeps its relative reference and is listed in `overBudget`.
 * @param html - the bundled document, whose relative references resolve against `root`.
 * @param root - the composition folder.
 * @param maxBytes - most file bytes the document may embed in total.
 * @returns the document and the paths left over budget.
 */
export async function inlineMotionMedia(html: string, root: string, maxBytes: number): Promise<InlinedMotionMedia> {
  const references = mediaReferences(html)
  if (references.length === 0) return { html, overBudget: [] }
  const rootReal = await realpath(root)
  const urls = new Map<string, string>()
  const overBudget: string[] = []
  const replacements: { start: number; end: number; url: string }[] = []
  let spent = 0
  for (const reference of references) {
    const media = await localMedia(rootReal, reference.value)
    if (media === undefined) continue
    const size = (await stat(media.path)).size
    if (spent + size > maxBytes) {
      overBudget.push(reference.value)
      continue
    }
    spent += size
    let url = urls.get(media.path)
    if (url === undefined) {
      url = `data:${media.type};base64,${(await readFile(media.path)).toString('base64')}`
      urls.set(media.path, url)
    }
    const replacement = url + media.fragment
    replacements.push({ start: reference.start, end: reference.end, url: reference.quoted ? replacement : `"${replacement}"` })
  }
  let out = html
  for (const { start, end, url } of replacements.reverse()) out = out.slice(0, start) + url + out.slice(end)
  return { html: out, overBudget }
}

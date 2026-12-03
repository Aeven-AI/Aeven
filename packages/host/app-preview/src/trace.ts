/**
 * What a site's pages, scripts and stylesheets load from a folder a publish leaves out, such as `node_modules`: the
 * references in their text, resolved to paths inside the site. A publish adds the files these name, and what those
 * files reference in turn, so a page that imports a library through an import map still works once published.
 * @module
 */
import { posix } from 'node:path'

/** Files whose text is searched for references. */
export const TRACED = /\.(?:html?|m?js|css)$/i

/**
 * Quoted strings that could be a path or a module specifier: no whitespace, quotes or markup inside. The character
 * class holds no quote, so a failed match ends at the first character outside it and scanning stays linear.
 */
const QUOTED = /["'`]([^"'`\s\\<>(){}|^]{1,512})["'`]/g

/** Unquoted CSS `url(...)` values. */
const CSS_URL = /url\(\s*([^"'()\s]{1,512})\s*\)/g

/** An HTML document's import maps. */
const IMPORT_MAP = /<script\b[^>]*\btype\s*=\s*["']?importmap["']?[^>]*>([\s\S]*?)<\/script\s*>/gi

/** A reference with a scheme or a host, which leads outside the site. */
const ELSEWHERE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/**
 * The strings in a file's text that may reference another file.
 * @param text - the file's text.
 * @returns every candidate, unresolved and possibly repeated.
 */
export function referencesIn(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(QUOTED)) found.push(match[1] as string)
  for (const match of text.matchAll(CSS_URL)) found.push(match[1] as string)
  return found
}

/**
 * The module specifiers an HTML document's import maps define, each with the path inside the site it maps to.
 * @param text - the document's text.
 * @param place - the document's path inside the site.
 * @returns specifier to site path; a specifier ending in `/` maps every specifier it starts.
 */
export function importMapsIn(text: string, place: string): Map<string, string> {
  const mapped = new Map<string, string>()
  for (const match of text.matchAll(IMPORT_MAP)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(match[1] as string)
    } catch {
      // A malformed import map is the page's own error: the browser ignores it too.
      continue
    }
    const imports = (parsed as { imports?: unknown } | null)?.imports
    if (imports === null || typeof imports !== 'object') continue
    for (const [specifier, target] of Object.entries(imports)) {
      if (typeof target !== 'string') continue
      const resolved = sitePath(place, target)
      if (resolved !== undefined) mapped.set(specifier, specifier.endsWith('/') && !resolved.endsWith('/') ? `${resolved}/` : resolved)
    }
  }
  return mapped
}

/**
 * Resolve a reference made by a file of the site.
 * @param from - the referencing file's path inside the site.
 * @param reference - the reference as written: relative, from the site's root, or a specifier an import map defines.
 * @param maps - the site's import maps, from {@link importMapsIn}.
 * @returns the path inside the site it names, or undefined for one that leads outside it.
 */
export function resolveReference(from: string, reference: string, maps: ReadonlyMap<string, string>): string | undefined {
  const exact = maps.get(reference)
  if (exact !== undefined) return exact
  let prefix = ''
  for (const key of maps.keys()) if (key.endsWith('/') && reference.startsWith(key) && key.length > prefix.length) prefix = key
  if (prefix !== '') return posix.normalize(`${maps.get(prefix) as string}${reference.slice(prefix.length)}`)
  return sitePath(from, reference)
}

/**
 * Resolve a URL reference against the referencing file's place, with the site's root as `/`.
 * @returns the path inside the site, without query or fragment, or undefined for one that leads outside it.
 */
function sitePath(from: string, reference: string): string | undefined {
  let clean = reference.replace(/[?#].*$/, '')
  if (clean === '' || ELSEWHERE.test(clean)) return undefined
  try {
    clean = decodeURIComponent(clean)
  } catch {
    // A malformed escape names no file.
    return undefined
  }
  const joined = posix.normalize(clean.startsWith('/') ? clean.slice(1) : posix.join(posix.dirname(from), clean))
  if (joined === '.' || joined === '..' || joined.startsWith('../') || joined.startsWith('/')) return undefined
  return joined
}

/**
 * Whether a path inside the site lies in a folder a publish leaves out.
 * @param place - the path.
 * @param leftOut - names of the folders a publish leaves out.
 * @returns true when one of its folders has such a name.
 */
export function isLeftOut(place: string, leftOut: ReadonlySet<string>): boolean {
  return place.split('/').slice(0, -1).some(segment => leftOut.has(segment))
}

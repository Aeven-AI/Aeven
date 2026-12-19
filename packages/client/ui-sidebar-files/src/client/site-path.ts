/**
 * The path pill of an HTML file in the Files viewer: a page of a site shows as its path from the site's folder, the
 * folder of the page the reader opened, and a path typed there names another page of the same site.
 * @module
 */
import { resolveReference } from './preview.ts'

/**
 * The folder a file is in.
 * @param path - a file path, `/`-joined.
 * @returns its folder, empty for a file at the root.
 */
export function siteOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

/**
 * How the pill shows a page.
 * @param site - the site's folder.
 * @param path - the page's path.
 * @returns the page's path from the site's folder, with a leading `/`, or the path itself for a page outside it.
 */
export function sitePath(site: string, path: string): string {
  if (site === '') return path.startsWith('/') ? path : `/${path}`
  return path.startsWith(`${site}/`) ? path.slice(site.length) : path
}

/**
 * The page a typed path names.
 * @param site - the site's folder.
 * @param typed - the text typed in the pill: from the site's folder with or without a leading `/`; a trailing `/`
 * names the folder's `index.html`.
 * @returns the page's path, or undefined for an empty path or one that climbs above the site's root.
 */
export function pageOf(site: string, typed: string): string | undefined {
  const text = typed.trim().replace(/[?#].*$/, '')
  if (text === '' || text === '/') return text === '/' ? resolveReference(site, 'index.html') : undefined
  const relative = text.replace(/^\/+/, '')
  return resolveReference(site, relative.endsWith('/') ? `${relative}index.html` : relative)
}

/** Files a plain page loads: pages, scripts, styles, data, pictures and fonts. */
const LOADED = /\.(?:html?|css|[cm]?js|json|svg|png|jpe?g|gif|webp|avif|woff2?|wasm|glb|gltf)$/i

/**
 * Whether a changed file may show in an open page of a site served as plain files.
 * @param changed - the changed file's path.
 * @param site - the site's folder, written as `changed` is, with or without a trailing `/`; null for no such page.
 * @returns true for a file in the folder of a kind a page loads, outside folders whose names start with a dot and
 * `node_modules`.
 */
export function loadedBySite(changed: string, site: string | null): boolean {
  if (site === null || !LOADED.test(changed)) return false
  const folder = site.replace(/\/+$/, '')
  if (folder !== '' && !changed.startsWith(`${folder}/`)) return false
  return !changed.slice(folder.length).split('/').some(segment => segment.startsWith('.') || segment === 'node_modules')
}

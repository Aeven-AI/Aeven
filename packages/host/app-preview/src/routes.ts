/**
 * The addresses of a preview site that the Files pane's path pill lists: an app's routes as its source declares them,
 * or a plain site's pages.
 * @module
 */

/** Source files whose route declarations are read. */
export const ROUTE_SOURCES = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i

/**
 * Route declarations with a literal path: a route object's `path: '/x'` (React Router, Vue Router and route
 * configurations of their kind), a JSX `path="/x"` or `path={'/x'}`, and TanStack Router's `createFileRoute('/x')`.
 */
const DECLARATIONS = [
  /\bpath\s*:\s*(['"`])(\/[^'"`\s]*)\1/g,
  /\bpath\s*=\s*\{?\s*(['"`])(\/[^'"`\s]*)\1/g,
  /\bcreate(?:Lazy)?FileRoute\s*\(\s*(['"`])(\/[^'"`\s]*)\1/g,
]

/**
 * An address a reader can open as written: no parameter, wildcard, optional or grouping segment, and no layout
 * segment, whose name starts with `_` in TanStack Router.
 * @param path - a declared path, starting with `/`.
 * @returns the address without a trailing `/`, `/` for the root, or undefined for a path that names no one address.
 */
function addressOf(path: string): string | undefined {
  if (/[:$*?()[\]{}]/.test(path)) return undefined
  const segments = path.split('/').filter(segment => segment !== '')
  if (segments.some(segment => segment.startsWith('_'))) return undefined
  return `/${segments.join('/')}`
}

/**
 * The addresses one source file's route declarations name.
 * @param text - the file's text.
 * @returns each address the file declares with a literal path.
 */
export function routesIn(text: string): string[] {
  const found: string[] = []
  for (const pattern of DECLARATIONS) {
    for (const match of text.matchAll(pattern)) {
      const address = match[2] === undefined ? undefined : addressOf(match[2])
      if (address !== undefined) found.push(address)
    }
  }
  return found
}

/** A source file of Expo Router's routes: one in `app/` or `src/app/` of the project. */
const EXPO_ROUTE = /^(?:src\/)?app\/(.+)\.[jt]sx?$/

/**
 * The address an Expo project's source file answers: Expo Router reads routes from the places of the files in its
 * `app` folder. A folder name in parentheses groups files without appearing in their addresses.
 * @param place - the file's path inside the project folder, `/`-joined.
 * @returns the address, or undefined for a layout, an API route, a route with a parameter and any other file.
 */
export function expoAddress(place: string): string | undefined {
  const route = EXPO_ROUTE.exec(place)?.[1]
  if (route === undefined || /(?:^|\/)[_+]|\+api$|[[\]]|\.(?:ios|android|native|web)$/.test(route)) return undefined
  const segments = route.split('/').filter(segment => !/^\(.*\)$/.test(segment))
  if (segments.at(-1) === 'index') segments.pop()
  return `/${segments.join('/')}`
}

/**
 * The address of a plain site's page.
 * @param place - the page's path inside the site's folder, `/`-joined.
 * @returns `/` for the folder's index page, the folder's address for a nested index page, else the page's path.
 */
export function pageAddress(place: string): string {
  if (place === 'index.html') return '/'
  return place.endsWith('/index.html') ? `/${place.slice(0, -'index.html'.length)}` : `/${place}`
}

/**
 * One list of addresses for the pill: each once, the root first, the rest in order.
 * @param addresses - addresses in any order, repeats included.
 * @returns the sorted, distinct addresses.
 */
export function sortedAddresses(addresses: Iterable<string>): string[] {
  return [...new Set(addresses)].sort((left, right) => (left === '/' ? -1 : right === '/' ? 1 : left.localeCompare(right)))
}

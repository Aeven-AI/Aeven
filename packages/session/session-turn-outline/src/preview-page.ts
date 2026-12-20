/**
 * Which page an unmarked Turn's app card opens, read from what the Turn did with the page: it showed the page in the
 * Files sidebar, or a build it ran wrote the page. The Turn must also have written code in the page's app folder, so a
 * page it only looked at, fetched, or received with a `git pull` makes no card. The chat's app card and the Host's
 * Created list both read it, so they open the same page.
 * @module @aeven/session-turn-outline/preview-page
 */

import type { ProducedPath } from './produced.ts'

/** A web page. */
const WEB_PAGE = /\.html?$/i
/** A site's or app's entry page, by its path. */
const INDEX_PAGE = /(?:^|\/)index\.html?$/i
/** Files an app's page is made from: web sources, shaders, and the scripts that generate pages. */
const CODE = /\.(?:html?|css|s[ac]ss|less|[cm]?[jt]sx?|vue|svelte|astro|wgsl|glsl|py|rb|php|go|rs)$/i
/** The folders, at the end of a folder's path, that a build writes an app's page into. */
const BUILD_OUTPUT = /(?:^|\/)(?:dist\/client|dist|\.output\/public|build)$/i

/**
 * A path with forward slashes and no leading `./`.
 * @param path - a path in either separator spelling.
 * @returns the normal path.
 */
export const normal = (path: string): string => path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')

/** The folder of a normal path, empty at the root. */
const folderOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0))

/** A normal path without its extension. */
const stemOf = (path: string): string => path.replace(/\.[^./]+$/, '')

/** The app's folder of a page: the folder above the build output that holds it, else its own folder. */
const appFolderOf = (page: string): string => folderOf(page).replace(BUILD_OUTPUT, '')

/** Whether a path is absolute, on either platform. */
const isAbsolute = (path: string): boolean => /^(?:\/|~|[A-Za-z]:\/)/.test(path)

/**
 * Whether two normal paths name one file, where one may be absolute and the other relative to a folder above it: a
 * command's outputs are recorded by their full path, and a file tool's by the path the model wrote.
 * @param a - one normal path.
 * @param b - the other normal path.
 * @returns whether both name one file.
 */
export function samePath(a: string, b: string): boolean {
  if (a === b) return true
  if (isAbsolute(a) === isAbsolute(b)) return false
  return isAbsolute(a) ? a.endsWith(`/${b}`) : b.endsWith(`/${a}`)
}

/** Whether a normal path lies in a folder, where either may be relative to a folder above the other. */
function inFolder(path: string, folder: string): boolean {
  if (folder === '') return !isAbsolute(path)
  if (path.startsWith(`${folder}/`)) return true
  if (isAbsolute(path) === isAbsolute(folder)) return false
  if (isAbsolute(path)) return path.includes(`/${folder}/`)
  for (let above = folderOf(path); above !== ''; above = folderOf(above)) {
    if (folder.endsWith(`/${above}`)) return true
  }
  return false
}

/**
 * The test for the code of the apps a Turn worked on: every file in the folder of the app whose page it previews, and
 * the web code in the folder of each index page it changed. A document's own page is no app: its sources, such as a
 * resume's `cv.json`, are not code a reader opens.
 * @param recorded - the Turn's recorded paths.
 * @param preview - the page {@link previewPage} found, or undefined.
 * @returns whether a path is one of those files.
 */
export function appCode(recorded: readonly ProducedPath[], preview: ProducedPath | undefined): (path: string) => boolean {
  const entries = recorded.filter(file => file.appEntry === true && WEB_PAGE.test(file.path))
  const previews = [...preview === undefined ? [] : [preview], ...entries]
    .map(file => appFolderOf(normal(file.path)))
  const documents = recorded
    .filter(file => file.declared === true && !WEB_PAGE.test(file.path))
    .map(file => stemOf(normal(file.path)))
  const indexes = recorded
    .filter(file => file.appEntry !== false && file.opened !== true && INDEX_PAGE.test(normal(file.path)))
    .map(file => normal(file.path))
    .filter(path => !documents.some(stem => samePath(stem, stemOf(path))))
    .map(appFolderOf)
  return (written) => {
    const path = normal(written)
    return previews.some(folder => inFolder(path, folder)) || (CODE.test(path) && indexes.some(folder => inFolder(path, folder)))
  }
}

/**
 * The page the Turn's app card opens. The page the Turn opened last wins; otherwise the page a build wrote, the one
 * nearest the app's folder first, such as a standalone `game.html` before `dist/index.html`.
 * @param recorded - the Turn's recorded paths, including its preview candidates.
 * @returns the recorded page, under the path a changed file of the Turn already has for it, or undefined when the Turn
 * marked a preview itself or no candidate belongs to an app it worked on.
 */
export function previewPage(recorded: readonly ProducedPath[]): ProducedPath | undefined {
  if (recorded.some(file => file.appEntry === true && WEB_PAGE.test(file.path))) return undefined
  const files = recorded.map(file => ({ file, path: normal(file.path) }))
  const written = files.filter(({ file }) => file.declared !== true && file.opened !== true)
  const changes = files.filter(({ file }) => file.opened !== true && file.built !== true)
  const qualifies = (page: string): boolean => {
    const folder = appFolderOf(page)
    // A page marked as a reference, or exported beside a document of the same name, is no app.
    if (changes.some(({ file, path }) => (file.appEntry === false && samePath(path, page))
      || (file.declared === true && !WEB_PAGE.test(path) && samePath(stemOf(path), stemOf(page))))) return false
    return written.some(({ path }) => CODE.test(path) && inFolder(path, folder))
  }
  const named = (page: { file: ProducedPath; path: string }): ProducedPath =>
    changes.find(({ path }) => samePath(path, page.path))?.file ?? page.file
  const opened = files.findLast(({ file, path }) => file.opened === true && qualifies(path)
    // A page inside a site the Turn wrote the index of is one of the site's pages.
    && !(!INDEX_PAGE.test(path) && written.some(other => INDEX_PAGE.test(other.path)
      && samePath(folderOf(other.path), folderOf(path)))))
  if (opened !== undefined) return named(opened)
  const depth = (path: string): number => path.split('/').length
  const isBuildPage = (path: string): boolean => INDEX_PAGE.test(path) && BUILD_OUTPUT.test(folderOf(path))
  const built = files
    .filter(({ file, path }) => (file.built === true || (file.declared === true && isBuildPage(path))) && qualifies(path)
      // A project whose own index page the Turn changed or built runs from that page.
      && !changes.some(other => INDEX_PAGE.test(other.path) && samePath(folderOf(other.path), appFolderOf(path)))
      && !written.some(other => samePath(other.path, path)))
    .sort((a, b) => depth(a.path) - depth(b.path) || Number(isBuildPage(b.path)) - Number(isBuildPage(a.path))
      || Number(INDEX_PAGE.test(b.path)) - Number(INDEX_PAGE.test(a.path)))[0]
  return built === undefined ? undefined : named(built)
}

/** The built page that stands in for an app's source page when a card is drawn. */
import { realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'

/**
 * Find the build of an app beside its source page.
 * @param folder - absolute folder of the source page.
 * @param pages - candidate paths under the folder, best first, such as `dist/index.html`.
 * @returns the first candidate that exists and resolves inside the folder, or undefined when none does. A candidate
 *   reached through a link that leaves the folder is skipped: the card would otherwise draw a page its reader may not open.
 */
export async function builtPage(folder: string, pages: readonly string[]): Promise<string | undefined> {
  const root = await realpath(folder).catch(() => undefined)
  if (root === undefined) return undefined
  for (const page of pages) {
    const candidate = join(folder, page)
    const real = await realpath(candidate).catch(() => undefined)
    if (real?.startsWith(`${root}${sep}`) === true) return candidate
  }
  return undefined
}

/**
 * The film file of a composition folder, `renders/<folder>.mp4`, which `show_motion` stores: kept while no source
 * file changed since it was rendered, copied from the last review's render when that one is current, and rendered
 * otherwise.
 * @module
 */
import { copyFile, mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { currentRender, recordRender, type MotionQuality, type RenderedFilm } from '@aeven/motion'

/** Where a review writes its render inside the composition folder; each review replaces it. */
export const REVIEW_RENDER = join('renders', '.review.mp4')

/**
 * The film's MP4 inside its composition folder.
 * @param compositionDir - absolute composition folder.
 * @returns the absolute path `renders/<folder>.mp4`.
 */
export function filmPath(compositionDir: string): string {
  return join(compositionDir, 'renders', `${basename(compositionDir)}.mp4`)
}

/**
 * Bring the folder's film file up to date at `quality`.
 * @param compositionDir - absolute composition folder.
 * @param quality - the quality the film is rendered at, which a kept or copied render must match.
 * @param render - renders the folder to the given path; called only when neither the film nor the last review's
 *   render is current.
 * @returns the film on disk at {@link filmPath}.
 */
export async function currentFilm(
  compositionDir: string, quality: MotionQuality, render: (outputPath: string) => Promise<RenderedFilm>,
): Promise<RenderedFilm> {
  const outputPath = filmPath(compositionDir)
  const kept = await currentRender(compositionDir, outputPath, quality)
  if (kept !== undefined) return kept
  const reviewed = await currentRender(compositionDir, join(compositionDir, REVIEW_RENDER), quality)
  let film: RenderedFilm
  if (reviewed === undefined) {
    film = await render(outputPath)
  } else {
    await mkdir(dirname(outputPath), { recursive: true })
    await copyFile(reviewed.outputPath, outputPath)
    film = { ...reviewed, outputPath }
  }
  await recordRender(film, quality)
  return film
}

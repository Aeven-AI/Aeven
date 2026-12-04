/**
 * A motion film at its `show_motion` call. A call that stored the film as a video, and a call still running or
 * failed, is the shared video card; a call logged before films were stored as videos keeps the live-page card.
 * @module
 */
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
import type {} from './locales.ts'
import { MotionToolView } from './MotionToolView.tsx'
import { VideoToolView } from './VideoToolView.tsx'

/**
 * Whether a settled call's metadata names its film as a stored video.
 * @param meta - the result's presentation metadata.
 * @returns true when `film` is a video attachment.
 */
function storedAsVideo(meta: unknown): boolean {
  if (typeof meta !== 'object' || meta === null || !('film' in meta)) return false
  const film = meta.film
  return typeof film === 'object' && film !== null && 'mediaType' in film && film.mediaType === 'video/mp4'
}

/**
 * Render the film card of one `show_motion` call.
 * @param props - atomic call, current session, and Imagine translator.
 * @returns the video card, or the live-page card for a call that stored a page.
 */
export function FilmToolView(props: ToolCallViewProps & PropsLocale<'imagine'>) {
  const { block } = props
  const page = 'kind' in block && !block.isError && !storedAsVideo(block.meta)
  return page ? <MotionToolView {...props} /> : <VideoToolView {...props} film />
}

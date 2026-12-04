/**
 * A motion film at its `show_motion` call. A call whose film is a stored video, by its own result or by a
 * `tool/result-file` event added after it, and a call still running or failed, is the shared video card. A call
 * that stored a page keeps the live-page card until its video arrives, and asks the Host to render that video.
 * @module
 */
import { useEffect } from 'react'
import { hostFetch } from '@aeven/client-ui-primitives'
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
// Type-only: pulls the session-scoped standard props (`sessionId`).
import type {} from '@aeven/client-ui-session/client'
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

/** Calls this page already asked a video for, so a card that mounts again asks nothing. */
const asked = new Set<string>()

/**
 * Ask the Host to render a call's film to a video and add it to the conversation; the video then reaches the card
 * as the call's `laterFile`. The Host keeps rendering after an answer of 202, and a Host that does not write the
 * conversation's log answers 404 and leaves the video to the device that does.
 * @param sessionId - the conversation.
 * @param callId - the `show_motion` call.
 */
function askVideo(sessionId: string, callId: string): void {
  const key = `${sessionId}\u0000${callId}`
  if (asked.has(key)) return
  asked.add(key)
  void hostFetch(new URL('api/motion/film-video', document.baseURI), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, callId }),
  }).catch(() => {
    // A Host that cannot be reached leaves the page card as it is; the next page load asks again.
    asked.delete(key)
  })
}

/**
 * Render the film card of one `show_motion` call.
 * @param props - atomic call, current session, and Imagine translator.
 * @returns the video card, or the live-page card for a call whose film is still only a page.
 */
export function FilmToolView(props: ToolCallViewProps & PropsLocale<'imagine'>) {
  const { block, laterFile, sessionId } = props
  const page = 'kind' in block && !block.isError && !storedAsVideo(block.meta) && laterFile === undefined
  const callId = block.callId
  useEffect(() => {
    if (page) askVideo(String(sessionId), callId)
  }, [page, sessionId, callId])
  return page ? <MotionToolView {...props} /> : <VideoToolView {...props} film />
}

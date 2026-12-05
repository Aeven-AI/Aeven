/**
 * A motion film at its `show_motion` call: the shared video card. The film is the video the call's result cites,
 * or the one a `tool/result-file` event added after it. A call that stored its film as a page, as calls did before
 * films were stored as videos, asks the Host to render that video and waits on the card's loader until it arrives.
 * @module
 */
import { useEffect, useState } from 'react'
import { hostFetch } from '@aeven/client-ui-primitives'
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
// Type-only: pulls the session-scoped standard props (`sessionId`).
import type {} from '@aeven/client-ui-session/client'
import type {} from './locales.ts'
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

/** The request for each call's video this page made, so a card that mounts again asks nothing. */
const asked = new Map<string, Promise<boolean>>()

/**
 * Ask the Host to render a call's film to a video and add it to the conversation; the video then reaches the card
 * as the call's `laterFile`. The Host keeps rendering after an answer of 202.
 * @param sessionId - the conversation.
 * @param callId - the `show_motion` call.
 * @returns whether the Host holds or is rendering the video; false when it cannot, such as a Host that does not
 * write the conversation's log, which answers 404 and leaves the video to the device that does.
 */
function askVideo(sessionId: string, callId: string): Promise<boolean> {
  const key = `${sessionId}\u0000${callId}`
  const known = asked.get(key)
  if (known !== undefined) return known
  const answer = hostFetch(new URL('api/motion/film-video', document.baseURI), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, callId }),
  }).then(response => response.ok, () => {
    // A Host that cannot be reached is asked again by the next card that mounts.
    asked.delete(key)
    return false
  })
  asked.set(key, answer)
  return answer
}

/**
 * Render the film card of one `show_motion` call.
 * @param props - atomic call, current session, and Imagine translator.
 * @returns the video card.
 */
export function FilmToolView(props: ToolCallViewProps & PropsLocale<'imagine'>) {
  const { block, laterFile, sessionId } = props
  const page = 'kind' in block && !block.isError && !storedAsVideo(block.meta) && laterFile === undefined
  const callId = block.callId
  const [refused, setRefused] = useState(false)
  useEffect(() => {
    if (!page) return undefined
    let current = true
    void askVideo(String(sessionId), callId).then((ok) => { if (current) setRefused(!ok) })
    return () => { current = false }
  }, [page, sessionId, callId])
  return <VideoToolView {...props} film preparing={page && !refused} />
}

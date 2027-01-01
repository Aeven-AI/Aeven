/** In-place generated video backed by the existing atomic tool-call node. @module */
import { useState } from 'react'
import { Spinner } from '@aeven/client-ui-primitives'
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
// Type-only: pulls the session-scoped standard props (`sessionId`).
import type {} from '@aeven/client-ui-session/client'
import type {} from './locales.ts'
import { failureMessage } from './blocked-media.ts'
import { attachmentAddress, ImagePromptControl, ReportPictureControl } from './ImageToolView.tsx'
import { ErrorDetailControl } from './ErrorDetailControl.tsx'
import { VideoPlayer, videoPlayerLabels } from '@aeven/client-ui-primitives'
import css from './ImageToolView.module.css'

/** The ratio a call that names none is framed at. */
const DEFAULT_RATIO = 16 / 9

/** Aspect ratios a call may name, as `width / height`; `adaptive` follows the first frame and is drawn landscape. */
const RATIOS: Readonly<Record<string, number>> = {
  '16:9': DEFAULT_RATIO,
  '4:3': 4 / 3,
  '1:1': 1,
  '3:4': 3 / 4,
  '9:16': 9 / 16,
  '21:9': 21 / 9,
}

/**
 * The name a saved clip takes: the attachment's own, else the first bytes of
 * its content digest plus the extension its media type names.
 * @param attachment - the stored clip's durable reference.
 * @returns the file name the clip is saved under.
 */
function clipFileName(attachment: { attachmentId: string; mediaType: string; name?: string | undefined }): string {
  if (attachment.name !== undefined && attachment.name !== '') return attachment.name
  const digest = attachment.attachmentId.replace(/^sha256:/, '').slice(0, 12)
  return `${digest}.${attachment.mediaType.split('/')[1] ?? 'mp4'}`
}

/**
 * The shape a settled call recorded for its clip.
 * @param meta - the result's presentation metadata.
 * @returns `width / height`, or undefined when the result recorded no positive size.
 */
function recordedRatio(meta: unknown): number | undefined {
  if (typeof meta !== 'object' || meta === null || !('width' in meta) || !('height' in meta)) return undefined
  const { width, height } = meta
  return typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? width / height : undefined
}

/**
 * Render a generation placeholder, the finished clip with its playback
 * controls, or the call's failure.
 * @param props - atomic call, current session, and Imagine translator; `film` words the card for a motion film, and
 * `preparing` keeps a settled call that has no clip yet on its loader, for a film whose video is being rendered.
 * @returns the video frame retained at this call's transcript position.
 */
export function VideoToolView({ block, sessionId, laterFile, t, film = false, preparing = false }: ToolCallViewProps & PropsLocale<'imagine'> & {
  film?: boolean
  preparing?: boolean
}) {
  const settled = 'kind' in block
  const argsRaw = settled ? block.call?.argsRaw : block.argsRaw
  let prompt = ''
  let requested = DEFAULT_RATIO
  try {
    const args: unknown = JSON.parse(argsRaw ?? '{}')
    if (typeof args === 'object' && args !== null) {
      if ('prompt' in args && typeof args.prompt === 'string') prompt = args.prompt
      if ('aspect_ratio' in args && typeof args.aspect_ratio === 'string') requested = RATIOS[args.aspect_ratio] ?? requested
    }
  } catch {
    // Invalid tool arguments have no generation prompt; the failure remains visible.
  }
  // The frame holds the requested shape while the clip renders, then the shape the result recorded, then the
  // shape the clip actually has once its metadata loads.
  const [loaded, setLoaded] = useState<number | undefined>(undefined)
  const ratio = loaded ?? (settled ? recordedRatio(block.meta) : undefined) ?? requested
  const failed = settled && block.isError
  // The clip the result cites, else the one a `tool/result-file` event added to the call after it.
  const file = settled && !failed
    ? block.content.flatMap(content => content.type === 'file' ? [content.attachment] : [])[0] ?? laterFile
    : undefined
  let src: string | undefined
  let poster: string | undefined
  if (file !== undefined) {
    src = attachmentAddress(String(sessionId), String(file.attachmentId))
    // The Host's frame of the stored clip, shown at once while the clip itself loads.
    const still = new URL('api/artifact-preview', document.baseURI)
    still.searchParams.set('sessionId', String(sessionId))
    still.searchParams.set('path', clipFileName(file))
    still.searchParams.set('copy', String(file.attachmentId))
    still.searchParams.set('whole', '1')
    poster = still.href
  }
  return (
    <figure className={css.root} data-generated-video-call={block.callId} data-state={failed ? 'error' : settled ? 'settled' : 'running'}>
      <div className={css.frames} data-frames={1}>
        <div
          className={css.frame}
          data-generated-video-frame=""
          data-failed={failed ? '' : undefined}
          data-orientation={ratio < 1 ? 'portrait' : 'landscape'}
          style={failed ? undefined : { aspectRatio: String(ratio) }}
        >
          {failed ? (
            <ErrorDetailControl title={t(film ? 'motion.failed' : 'video.failed')} message={failureMessage(block, t)} t={t} />
          ) : src !== undefined ? (
            <VideoPlayer
              src={src}
              label={t(film ? 'motion.label' : 'video.label')}
              saveName={file === undefined ? 'video.mp4' : clipFileName(file)}
              labels={videoPlayerLabels(t)}
              onRatio={(ratio) => { setLoaded(ratio) }}
              poster={poster}
            />
          ) : settled && !preparing ? (
            <span className={css.status}>{t('video.unavailable')}</span>
          ) : null}
          {prompt !== '' && <ImagePromptControl prompt={prompt} t={t} />}
          {file !== undefined && poster !== undefined && (
            <ReportPictureControl sessionId={String(sessionId)} attachmentId={String(file.attachmentId)} prompt={prompt} picture={poster} />
          )}
          {(!settled || (preparing && !failed && src === undefined)) && (
            <span className={css.loader} role="status" aria-label={t(film ? 'motion.pending' : 'video.generating')}>
              <Spinner />
            </span>
          )}
        </div>
      </div>
    </figure>
  )
}

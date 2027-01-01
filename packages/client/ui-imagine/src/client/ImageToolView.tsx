/** In-place generated images backed by the existing atomic tool-call node. @module */
import { useState } from 'react'
import { CopyIconButton, IconCloseOutline16, IconLucideFlag, IconLucideTerminal, Modal, Spinner, Tooltip, useSafetyActions } from '@aeven/client-ui-primitives'
import type { ToolCallViewProps } from '@aeven/client-ui-tool/client'
import type { PropsLocale } from '@aeven/client-ui-slots'
import type {} from './locales.ts'
import { failureMessage } from './blocked-media.ts'
import { ErrorDetailControl } from './ErrorDetailControl.tsx'
import css from './ImageToolView.module.css'

/**
 * The prompt control over one generated image: a round trigger in the image's
 * lower-left corner opening the prompt that produced it in the app's dialog.
 * @param props.prompt - the generation prompt the call carried.
 * @param props.t - the Imagine translator.
 * @returns the trigger and, while open, the prompt dialog.
 */
export function ImagePromptControl({ prompt, t }: { prompt: string; t: PropsLocale<'imagine'>['t'] }) {
  const [open, setOpen] = useState(false)
  const close = (): void => { setOpen(false) }
  return (
    <>
      <Tooltip label={t('image.prompt.show')} side="top">
        <button
          type="button"
          className={css.promptTrigger}
          data-image-prompt=""
          aria-label={t('image.prompt.show')}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => { setOpen(true) }}
        >
          <IconLucideTerminal />
        </button>
      </Tooltip>
      <Modal open={open} headless onClose={close} title={t('image.prompt.title')} className={css.promptDialog as string}>
        <header className={css.promptHeader}>
          <h2 className={css.promptTitle}>{t('image.prompt.title')}</h2>
          <span className={css.promptActions}>
            <CopyIconButton text={prompt} label={t('image.prompt.copy')} copiedLabel={t('image.prompt.copied')} />
            <button type="button" className={css.promptClose} aria-label={t('image.prompt.close')} onClick={close}>
              <IconCloseOutline16 size={14} />
            </button>
          </span>
        </header>
        <div className={`${css.promptBody} no-scrollbar`} data-image-prompt-card="">
          <p className={css.promptText}>{prompt}</p>
        </div>
      </Modal>
    </>
  )
}

/**
 * The report control of one generated image or video: the prompt control's disc in the frame's opposite corner. Only the
 * iPhone and iPad app offers it.
 * @param props.sessionId - the conversation.
 * @param props.attachmentId - the stored image or video.
 * @param props.prompt - the words it was made from.
 * @param props.picture - the address of the image, or of the video's still.
 * @returns the control, or null outside that app.
 */
export function ReportPictureControl({ sessionId, attachmentId, prompt, picture }: {
  sessionId: string
  attachmentId: string
  prompt: string
  picture: string
}) {
  const safety = useSafetyActions()
  if (safety === undefined) return null
  return (
    <Tooltip label={safety.labels.report} side="top">
      <button
        type="button"
        className={`${css.promptTrigger} ${css.reportTrigger}`}
        data-report-picture=""
        aria-label={safety.labels.report}
        aria-haspopup="dialog"
        onClick={() => {
          safety.report({ kind: 'picture', subject: { sessionId, messageId: attachmentId }, excerpt: prompt, pictures: [picture] })
        }}
      >
        <IconLucideFlag />
      </button>
    </Tooltip>
  )
}

/**
 * The frame orientation a call's own request names: a `WIDTHxHEIGHT` size or a
 * `W:H` aspect ratio, whichever the call carries.
 * @param args - the call's parsed tool arguments.
 * @returns the requested orientation — a square request frames landscape — or `undefined` for a request that names
 * none: a resolution tier, `auto`, or no size.
 */
function requestedOrientation(args: object): 'portrait' | 'landscape' | undefined {
  const row = args as { size?: unknown; aspectRatio?: unknown; aspect_ratio?: unknown }
  for (const value of [row.size, row.aspectRatio, row.aspect_ratio]) {
    if (typeof value !== 'string') continue
    const named = /^(\d+)\s*[x:]\s*(\d+)$/.exec(value)
    if (named === null) continue
    return Number(named[2]) > Number(named[1]) ? 'portrait' : 'landscape'
  }
  return undefined
}

/**
 * The address the Host serves one stored attachment at.
 * @param sessionId - the conversation.
 * @param attachmentId - the attachment.
 * @returns the absolute URL.
 */
export function attachmentAddress(sessionId: string, attachmentId: string): string {
  const url = new URL('api/attachment-file', document.baseURI)
  url.searchParams.set('sessionId', sessionId)
  url.searchParams.set('id', attachmentId)
  return url.href
}

/**
 * Render a generation placeholder, its durable gallery, or the call's failure.
 * @param props - atomic call, shared image renderer and Imagine translator.
 * @returns the image lane retained at this call's transcript position.
 */
export function ImageToolView({ block, sessionId, renderImages, t }: ToolCallViewProps & PropsLocale<'imagine'>) {
  const settled = 'kind' in block
  const argsRaw = settled ? block.call?.argsRaw : block.argsRaw
  let prompt = ''
  let count = 1
  let asked: 'portrait' | 'landscape' | undefined = undefined
  try {
    const args: unknown = JSON.parse(argsRaw ?? '{}')
    if (typeof args === 'object' && args !== null) {
      if ('prompt' in args && typeof args.prompt === 'string') prompt = args.prompt
      if ('n' in args && typeof args.n === 'number' && Number.isInteger(args.n) && args.n > 0) count = args.n
      asked = requestedOrientation(args)
    }
  } catch {
    // Invalid tool arguments have no generation prompt; the failure remains visible.
  }
  const failed = settled && block.isError
  const images = settled && !failed ? block.content.flatMap(content => content.type === 'image' ? [{ attachment: content.attachment }] : []) : []
  // One placeholder per image the call asks for, and never fewer than it
  // delivered: a two-image generation reserves two frames, each showing its own.
  const frames = Math.max(count, images.length)
  // A frame takes the shape its image is shown in, not the shape the provider
  // happened to return: landscape tiles are 3:2 and portrait tiles 2:3, and the
  // image covers whichever box it lands in. A frame with no image yet takes the
  // shape the call asked for, so the placeholder reserves the exact box the
  // image later fills.
  const orientationOf = (index: number): 'portrait' | 'landscape' => {
    const attachment = images[index]?.attachment
    if (attachment !== undefined) return attachment.height > attachment.width ? 'portrait' : 'landscape'
    return asked ?? 'landscape'
  }
  return (
    <figure className={css.root} data-generated-image-call={block.callId} data-state={failed ? 'error' : settled ? 'settled' : 'running'} data-image-count={frames}>
      <div className={css.frames} data-frames={frames}>
        {failed ? (
          <div className={css.frame}>
            <ErrorDetailControl title={t('image.failed')} message={failureMessage(block, t)} t={t} />
            {prompt !== '' && <ImagePromptControl prompt={prompt} t={t} />}
          </div>
        ) : Array.from({ length: frames }, (_, index) => (
          <div
            className={css.frame}
            key={index}
            data-generated-image-frame={index}
            data-orientation={orientationOf(index)}
          >
            {images[index] !== undefined && renderImages !== undefined
              ? renderImages({ images: [images[index]], align: 'start', layout: 'fill' })
              : <span className={css.status}>{t('image.unavailable')}</span>}
            {prompt !== '' && <ImagePromptControl prompt={prompt} t={t} />}
            {images[index] !== undefined && (
              <ReportPictureControl
                sessionId={String(sessionId)}
                attachmentId={String(images[index].attachment.attachmentId)}
                prompt={prompt}
                picture={attachmentAddress(String(sessionId), String(images[index].attachment.attachmentId))}
              />
            )}
            {!settled && (
              <span className={css.loader} role="status" aria-label={t('image.generating')}>
                <Spinner />
              </span>
            )}
          </div>
        ))}
      </div>
    </figure>
  )
}

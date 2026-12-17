/**
 * The popup a Created card that is no picture or clip opens, in the Inspiration page's popup layout: the picture the
 * card drew on the left, and in the right-hand column the artifact's title, its kind and date, and its actions. One
 * opens the file itself, or an app's published site; a round one left of the last opens the file's share dialog; the
 * last opens the conversation with the file beside it, as a card did before the popup. A Markdown document shows its
 * own text in the column instead of a picture, fading in as the popup grows from its loading height to the text's.
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, IconCloseOutline16, IconLucideShare2, MarkdownText, Modal, Spinner, Tooltip, type MarkdownLabels } from '@aeven/client-ui-primitives'
import type { PropsLocale } from '@aeven/client-ui-slots'
import type { Artifact } from '@aeven/host-artifacts/types'
import type {} from './locales.ts'
import css from './ArtifactDialog.module.css'

/** How far a Markdown document's text has loaded. */
type Text = { readonly status: 'loading' } | { readonly status: 'ready'; readonly text: string } | { readonly status: 'failed' }

/** What a Markdown document's popup reads and renders. */
export interface MarkdownSource {
  /**
   * Read the document's text.
   * @returns the text, or `null` when it could not be read.
   */
  read: () => Promise<string | null>
  /** The Markdown renderer's copy. */
  labels: MarkdownLabels
}

/**
 * Render one artifact's popup.
 * @param props.artifact - the artifact the card stands for.
 * @param props.picture - the picture its card drew, absent when the card drew none.
 * @param props.markdown - a Markdown document's text source; absent shows the picture.
 * @param props.openFile - open the file itself; absent hides that action.
 * @param props.onShare - open the file's share dialog; absent hides that action.
 * @param props.onShareNear - the pointer or the focus reached the share action, ahead of a press.
 * @param props.t - the Artifacts translator.
 * @param props.onConversation - open the conversation with the file beside it.
 * @param props.onClose - dismiss the popup.
 * @returns the popup.
 */
export function ArtifactDialog({ artifact, picture, markdown, openFile, onShare, onShareNear, t, onConversation, onClose }: {
  artifact: Artifact
  picture: string | undefined
  markdown: MarkdownSource | undefined
  openFile: (() => void) | undefined
  onShare: (() => void) | undefined
  onShareNear: () => void
  t: PropsLocale<'artifacts'>['t']
  onConversation: () => void
  onClose: () => void
}) {
  const made = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(artifact.createdAt), [artifact.createdAt])
  const [text, setText] = useState<Text>({ status: 'loading' })
  const read = markdown?.read
  useEffect(() => {
    if (read === undefined) return undefined
    let live = true
    void read().then(
      (value) => { if (live) setText(value === null ? { status: 'failed' } : { status: 'ready', text: value }) },
      () => { if (live) setText({ status: 'failed' }) },
    )
    return () => { live = false }
  }, [read])
  const stage = markdown === undefined ? picture : undefined
  return (
    <Modal
      open headless onClose={onClose} title={artifact.title}
      className={[css.dialog, stage === undefined ? css.solo : css.media, markdown === undefined ? '' : css.document, markdown !== undefined && text.status === 'loading' ? css.pending : ''].join(' ').trim()}
    >
      <div className={css.layout} data-art={stage === undefined ? 'none' : 'single'}>
        {stage !== undefined && (
          <div className={css.stage}>
            <img className={css.art} src={stage} alt="" />
          </div>
        )}
        <div className={css.detail}>
          <div className={css.head}>
            <div className={css.headText}>
              <h2 className={css.title}>{artifact.title}</h2>
              <p className={css.description}>{`${t(`kind.${artifact.kind}`)} · ${made}`}</p>
            </div>
            {/* jscpd:ignore-start */}
            {/* The close disc and scrolling body copy the image dialog's own, as every popup's header does. */}
            <button type="button" className={css.close} aria-label={t('dialog.close')} onClick={onClose}>
              <IconCloseOutline16 size={14} />
            </button>
          </div>
          <div className={`${css.body} no-scrollbar`}>
            {/* jscpd:ignore-end */}
            {markdown !== undefined && text.status === 'loading' && (
              <span className={css.state} role="status" aria-label={t('dialog.loading')}><Spinner /></span>
            )}
            {markdown !== undefined && text.status === 'failed' && <p className={`${css.state} ${css.shown}`}>{t('dialog.failed')}</p>}
            {markdown !== undefined && text.status === 'ready' && (
              <div className={css.shown}><MarkdownText text={text.text} labels={markdown.labels} animation={false} /></div>
            )}
          </div>
          <div className={css.foot}>
            {openFile !== undefined && (
              <Button variant="outline" className={css.action} onClick={openFile}>{t(artifact.kind === 'page' ? 'view' : 'dialog.open')}</Button>
            )}
            {onShare !== undefined && (
              <Tooltip label={t('dialog.share')} side="top" anchor="icon">
                <Button variant="outline" className={css.share} icon={<IconLucideShare2 />} aria-label={t('dialog.share')} onPointerEnter={onShareNear} onFocus={onShareNear} onClick={onShare} />
              </Tooltip>
            )}
            <Button variant="primary" className={css.action} onClick={() => { onClose(); onConversation() }}>{t('dialog.conversation')}</Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

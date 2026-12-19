/**
 * The share dialog: what publishing does, a thumbnail of the card the link
 * unfurls with, the link once it exists with its delete action, and the Create
 * link and Manage actions. A dialog opened on something already shared shows its
 * link and the card stored for it. A message and a workspace file share through
 * it alike.
 * @module @aeven/client-ui-message-share/client/ShareDialog
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Button, IconLucideLink, IconLucideList, IconLucideTrash, Modal, Spinner, Tooltip, writeClipboard,
} from '@aeven/client-ui-primitives'
import type { MessageShareDeleteValue, MessageShareFailureCode, MessageShareId, MessageShareLink, MessageSharePreview } from '@aeven/host-message-share/types'
import type { MessageShareActionProps, ShareOutcome } from './slots.ts'
import { ShareThumb } from './ShareThumb.tsx'
import css from './ShareAction.module.css'

/** The row that holds the link and its delete action, whose ends their tooltips stay within. */
const linkRow = (control: Element): Element | null => control.closest(`.${css.linkRow}`)

/** How long the button reads "Copied" after a copy. */
const COPIED_MS = 1500

/** Props of {@link ShareDialog}. */
export interface ShareDialogProps {
  readonly open: boolean
  /** Publishes what the dialog shares, or refreshes its link. */
  readonly share: () => Promise<ShareOutcome<MessageShareLink>>
  /** Draws the card the link will unfurl with, for the thumbnail. */
  readonly preview: () => Promise<ShareOutcome<MessageSharePreview>>
  /** The card last drawn in this page, shown while the card is drawn again; undefined when none was. */
  readonly drawn: () => MessageSharePreview | undefined
  /** The link this page last saw on what the dialog shares: null when it had none, undefined when nothing asked yet. */
  readonly known: () => MessageShareLink | null | undefined
  /** Finds the link what the dialog shares already has; null when it has none. */
  readonly existing: () => Promise<ShareOutcome<MessageShareLink | null>>
  /** Deletes a link. */
  readonly remove: (shareId: MessageShareId) => Promise<ShareOutcome<MessageShareDeleteValue>>
  /** The dialog's title. */
  readonly title: string
  /** What the link makes public. */
  readonly description: string
  /** The words for a refusal, by its code. */
  readonly failureText: (code: MessageShareFailureCode) => string
  readonly onClose: () => void
  readonly onManage: () => void
  readonly t: MessageShareActionProps['t']
}

/**
 * Hand a link to the reader: the system share sheet on a touch device that has
 * one, the clipboard elsewhere.
 * @param link - the link to hand over.
 * @returns whether the link was copied to the clipboard.
 */
async function deliver(link: MessageShareLink): Promise<boolean> {
  if (typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches) {
    // The person dismissing the share sheet rejects the promise; there is nothing to report.
    await navigator.share({ title: link.title, url: link.url }).catch(() => undefined)
    return false
  }
  return await writeClipboard(link.url)
}

/**
 * The share dialog.
 * @param props - the share, preview, last drawn card, last known link, lookup and delete verbs, the copy, and the close and
 * manage callbacks.
 * @returns the dialog, or null while closed.
 */
export function ShareDialog({
  open, preview, drawn, share, known, existing, remove, title, description, failureText, onClose, onManage, t,
}: ShareDialogProps) {
  const [link, setLink] = useState<MessageShareLink | null>(null)
  // The stored card of the link the dialog opened on: undefined while looking, null when there is none.
  const [card, setCard] = useState<string | null | undefined>(undefined)
  const [deleting, setDeleting] = useState(false)
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState(false)
  const [failure, setFailure] = useState<MessageShareFailureCode | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)
  // The lookup is read when the dialog opens, so a new function identity on a re-render looks nothing up again.
  const existingRef = useRef(existing)
  existingRef.current = existing
  const knownRef = useRef(known)
  knownRef.current = known

  useEffect(() => () => {
    alive.current = false
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current)
  }, [])

  // Each opening starts from the link this page last saw, before the first paint, and takes over what the Host finds;
  // a link created or deleted meanwhile stays as the reader left it.
  useLayoutEffect(() => {
    if (!open) return
    const seen = knownRef.current()
    setLink(seen ?? null)
    setCard(seen === undefined ? undefined : seen?.card ?? null)
    setDeleting(false)
    setPending(false)
    setCopied(false)
    setFailure(null)
    let current = true
    void existingRef.current().then((result) => {
      if (!current || !alive.current) return
      if (!result.ok && seen !== undefined) return
      const found = result.ok ? result.value : null
      setLink(previous => previous === (seen ?? null) ? found : previous)
      setCard(found?.card ?? null)
    })
    return () => { current = false }
  }, [open])

  const handOver = useCallback(async (current: MessageShareLink) => {
    if (!(await deliver(current)) || !alive.current) return
    setCopied(true)
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => {
      copiedTimer.current = null
      if (alive.current) setCopied(false)
    }, COPIED_MS)
  }, [])

  const onShare = useCallback(async () => {
    if (link !== null) {
      await handOver(link)
      return
    }
    setPending(true)
    setFailure(null)
    const result = await share()
    if (!alive.current) return
    setPending(false)
    if (!result.ok) {
      setFailure(result.code)
      return
    }
    setLink(result.value)
    await handOver(result.value)
  }, [handOver, link, share])

  const onDelete = useCallback(async () => {
    if (link === null) return
    setDeleting(true)
    const result = await remove(link.shareId)
    if (!alive.current) return
    setDeleting(false)
    if (!result.ok) {
      setFailure(result.code)
      return
    }
    setLink(null)
    setCopied(false)
  }, [link, remove])

  const label = copied ? 'dialog.copied' : link === null ? 'dialog.share' : 'dialog.copy'

  return (
    <>
      <Modal
        open={open}
        // Escape reaches both dialogs' listeners in one keydown; while the error dialog shows, only it closes.
        onClose={() => { if (failure === null) onClose() }}
        title={title}
        closeLabel={t('dialog.close')}
        contentClassName={css.shareContent ?? ''}
        width="min(480px, 100%)"
        footer={(
          <>
            <Tooltip label={t('dialog.manage')} side="top">
              <button type="button" className={css.manageButton} aria-label={t('dialog.manage')} onClick={onManage}>
                <IconLucideList />
              </button>
            </Tooltip>
            <Button
              variant="primary"
              className={css.createButton ?? ''}
              aria-busy={pending || undefined}
              onClick={() => { if (!pending) void onShare() }}
            >
              {/* Every label sits in one grid cell, so the button keeps the widest label's width. */}
              <span className={css.createLabels}>
                {(['dialog.share', 'dialog.copied', 'dialog.copy'] as const).map(key => (
                  <span key={key} aria-hidden={key !== label || undefined} data-current={key === label || undefined}>{t(key)}</span>
                ))}
              </span>
              <span className={css.createGlyph}>{pending ? <Spinner /> : <IconLucideLink />}</span>
            </Button>
          </>
        )}
      >
        <ShareThumb open={open} card={card} load={preview} lastDrawn={drawn} label={t('dialog.preview')} loadingLabel={t('dialog.previewLoading')} />
        <p className={css.description}>{description}</p>
        {link !== null && (
          <div className={css.linkRow}>
            <Tooltip label={t('manage.open')} side="top" boundary={linkRow}>
              <a className={css.linkPill} href={link.url} target="_blank" rel="noopener noreferrer" aria-label={t('manage.open')}>
                <IconLucideLink />
                <span>{link.url}</span>
              </a>
            </Tooltip>
            <Tooltip label={t('dialog.stop')} side="top" boundary={linkRow}>
              <button
                type="button"
                className={css.deleteButton}
                aria-label={t('dialog.stop')}
                aria-busy={deleting || undefined}
                onClick={() => { if (!deleting) void onDelete() }}
              >
                {deleting ? <Spinner /> : <IconLucideTrash />}
              </button>
            </Tooltip>
          </div>
        )}
      </Modal>
      {open && failure !== null && (
        <Modal
          open
          onClose={() => { setFailure(null) }}
          closeLabel={t('dialog.close')}
          title={t('error.title')}
          description={failureText(failure)}
          footer={<Button variant="primary" onClick={() => { setFailure(null) }}>{t('error.dismiss')}</Button>}
        />
      )}
    </>
  )
}

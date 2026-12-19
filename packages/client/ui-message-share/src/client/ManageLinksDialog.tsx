/**
 * The link manager: every link the signed-in account created, newest
 * first, each with a round picture, its title, what it shares, and its date; a
 * shared file shows its own thumbnail, a shared message the text of its link
 * card. The list loads a page at a time as it scrolls; each link is deletable on
 * its own.
 * @module @aeven/client-ui-message-share/client/ManageLinksDialog
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, IconLucideExternalLink, IconLucideTrash, Modal, Spinner, Tooltip } from '@aeven/client-ui-primitives'
import type {
  MessageShareCursor, MessageShareFailureCode, MessageShareId, MessageShareLink,
} from '@aeven/host-message-share/types'
import type { MessageShareActionProps, MessageShareInjected } from './slots.ts'
import css from './ShareAction.module.css'

/** Props of {@link ManageLinksDialog}. */
export interface ManageLinksDialogProps {
  readonly open: boolean
  readonly list: MessageShareInjected['list']
  readonly thumbnails: MessageShareInjected['thumbnails']
  readonly remove: MessageShareInjected['remove']
  readonly onClose: () => void
  readonly t: MessageShareActionProps['t']
}

/** The thumbnails of a shared message. */
const NO_THUMBNAILS: readonly string[] = []

/** One link's row, whose ends its actions' tooltips stay within. */
const linkRow = (control: Element): Element | null => control.closest(`.${css.row}`)

/** Where paging stands: more pages exist after `cursor`, or the list is complete. */
type Paging = { readonly kind: 'more'; readonly cursor: MessageShareCursor | undefined } | { readonly kind: 'done' }

/**
 * Format a link's date in the document's language.
 * @param time - Unix epoch milliseconds.
 * @returns the medium date.
 */
function formatDate(time: number): string {
  return new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'medium' }).format(time)
}

/**
 * A link's round picture: the first address that loads, or the plain disc when none does.
 * @param props.thumbnails - the shared file's own thumbnails, in the order to try them; undefined while they are still
 * being found.
 * @param props.card - the link card, tried last and cropped to its text.
 * @returns the picture.
 */
function LinkPicture({ thumbnails, card }: { readonly thumbnails: readonly string[] | undefined; readonly card: string | undefined }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const url = thumbnails === undefined
    ? undefined
    : [...thumbnails, ...card === undefined ? [] : [card]].find(candidate => !failed.has(candidate))
  return (
    <span className={css.rowPicture} data-card={(url !== undefined && url === card) || undefined}>
      {url !== undefined && (
        <img
          key={url} src={url} alt="" loading="lazy" decoding="async"
          onError={() => { setFailed(current => new Set(current).add(url)) }}
        />
      )}
    </span>
  )
}

/**
 * The link manager dialog.
 * @param props - the link verbs and the close callback.
 * @returns the dialog, or null while closed.
 */
export function ManageLinksDialog({ open, list, thumbnails, remove, onClose, t }: ManageLinksDialogProps) {
  const [items, setItems] = useState<readonly MessageShareLink[]>([])
  // The thumbnails found so far; a link without an entry is still being looked up.
  const [found, setFound] = useState<ReadonlyMap<MessageShareId, readonly string[]>>(new Map())
  const [paging, setPaging] = useState<Paging>({ kind: 'more', cursor: undefined })
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<MessageShareFailureCode | null>(null)
  const [removing, setRemoving] = useState<ReadonlySet<MessageShareId>>(new Set())
  const scrollRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const loadingRef = useRef(false)
  // Bumped by each opening, so a page that arrives afterwards is dropped.
  const generation = useRef(0)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  const loadMore = useCallback(async (from: Paging) => {
    if (from.kind === 'done' || loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    const started = generation.current
    const result = await list(from.cursor)
    if (!alive.current || started !== generation.current) return
    loadingRef.current = false
    setLoading(false)
    if (!result.ok) {
      setFailure(result.code)
      return
    }
    setFailure(null)
    setItems(current => [...current, ...result.value.items.filter(item => !current.some(known => known.shareId === item.shareId))])
    setPaging(result.value.nextCursor === null ? { kind: 'done' } : { kind: 'more', cursor: result.value.nextCursor })
    await thumbnails(result.value.items, (pictures) => { setFound(current => new Map([...current, ...pictures])) })
  }, [list, thumbnails])


  // Each opening reads the list afresh.
  useEffect(() => {
    if (!open) return
    generation.current += 1
    loadingRef.current = false
    setItems([])
    setFailure(null)
    setRemoving(new Set())
    setLoading(false)
    const first: Paging = { kind: 'more', cursor: undefined }
    setPaging(first)
    void loadMore(first)
  }, [open, loadMore])

  // The next page loads when the end of the list scrolls into view.
  useEffect(() => {
    const root = scrollRef.current
    const sentinel = sentinelRef.current
    if (!open || root === null || sentinel === null || paging.kind === 'done' || failure !== null) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) void loadMore(paging)
    }, { root, rootMargin: '120px 0px' })
    observer.observe(sentinel)
    return () => { observer.disconnect() }
  }, [open, paging, failure, loadMore, items.length])

  const onRemove = useCallback(async (shareId: MessageShareId) => {
    setRemoving(current => new Set(current).add(shareId))
    const result = await remove(shareId)
    if (!alive.current) return
    setRemoving((current) => {
      const next = new Set(current)
      next.delete(shareId)
      return next
    })
    if (!result.ok && result.code !== 'not-found') {
      setFailure(result.code)
      return
    }
    setItems(current => current.filter(item => item.shareId !== shareId))
  }, [remove])

  const empty = items.length === 0 && paging.kind === 'done' && failure === null

  return (
    <>
      <Modal
        open={open}
        // Escape reaches every stacked dialog's listener in one keydown; only the topmost closes.
        onClose={() => { if (failure === null) onClose() }}
        title={t('manage.title')}
        closeLabel={t('manage.close')}
        width="min(520px, 100%)"
      >
        <div ref={scrollRef} className={css.list} data-pending={(loading && items.length === 0) || undefined}>
          {items.map(item => (
            <div key={item.shareId} className={css.row} data-removing={removing.has(item.shareId) || undefined}>
              <a className={css.rowMain} href={item.url} target="_blank" rel="noopener noreferrer">
                {/* A message's card shows at once; a file's only once it is known to have no thumbnail. */}
                <LinkPicture thumbnails={item.kind === 'file' ? found.get(item.shareId) : NO_THUMBNAILS} card={item.card} />
                <span className={css.rowText}>
                  <span className={css.rowTitle}>{item.title}</span>
                  <span className={css.rowDate}>{t(`manage.kind.${item.kind}`)} · {formatDate(item.updatedAt)}</span>
                </span>
              </a>
              <span className={css.rowActions}>
                <Tooltip label={t('manage.open')} side="top" boundary={linkRow}>
                  <a className={css.iconButton} href={item.url} target="_blank" rel="noopener noreferrer" aria-label={t('manage.open')}>
                    <IconLucideExternalLink />
                  </a>
                </Tooltip>
                <Tooltip label={t('dialog.stop')} side="top" boundary={linkRow}>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('dialog.stop')}
                    aria-busy={removing.has(item.shareId) || undefined}
                    onClick={() => { if (!removing.has(item.shareId)) void onRemove(item.shareId) }}
                  >
                    <IconLucideTrash />
                  </button>
                </Tooltip>
              </span>
            </div>
          ))}
          {empty && <p className={css.empty}>{t('manage.empty')}</p>}
          {loading && <div className={css.loading} role="status" aria-label={t('manage.loading')}><Spinner /></div>}
          <div ref={sentinelRef} className={css.sentinel} aria-hidden="true" />
        </div>
      </Modal>
      {open && failure !== null && (
        <Modal
          open
          onClose={() => { setFailure(null) }}
          closeLabel={t('manage.close')}
          title={t('error.title')}
          description={t(`error.${failure}`)}
          footer={<Button variant="primary" onClick={() => { setFailure(null) }}>{t('error.dismiss')}</Button>}
        />
      )}
    </>
  )
}

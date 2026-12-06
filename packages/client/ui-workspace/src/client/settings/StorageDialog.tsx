/**
 * The Manage storage dialog of the Files group: the account's removable folders on the Host, grouped by what they hold,
 * each with its size and a checkbox, and **Move to Trash**; and the Trash view, where each trashed folder can be
 * restored or deleted and **Empty Trash** deletes them all.
 */
import { useEffect, useMemo, useState } from 'react'
import type {
  WorkspaceStorageChange, WorkspaceStorageItem, WorkspaceStorageKind, WorkspaceStorageView,
} from '@aeven/api-workspace-controller/client'
import { Button, LoadingBlock, Modal } from '@aeven/client-ui-primitives'
import type { FilesSectionProps } from './FilesSection.tsx'
import css from './StorageDialog.module.css'

/** The kinds in the order the dialog lists them. */
const KINDS: readonly WorkspaceStorageKind[] = ['versions', 'packages', 'copy']

/** Each kind's heading key. */
const KIND_KEY = {
  versions: 'storage.kind.versions',
  packages: 'storage.kind.packages',
  copy: 'storage.kind.copy',
} as const satisfies Record<WorkspaceStorageKind, string>

/**
 * A byte count as the reader reads sizes: KB below a megabyte, MB below a gigabyte, GB from there.
 * @param t - the group's translator, which owns the units.
 * @param bytes - the count.
 * @returns the formatted size.
 */
function byteSize(t: FilesSectionProps['t'], bytes: number): string {
  if (bytes >= 1024 ** 3) return t('storage.sizeGb', { n: new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / 1024 ** 3) })
  if (bytes >= 1024 ** 2) return t('storage.sizeMb', { n: new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(bytes / 1024 ** 2) })
  return t('storage.sizeKb', { n: new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Math.max(1, bytes / 1024)) })
}

/** A removable folder's name in the list: a copy's Workspace title when it has one, otherwise its path. */
function itemName(item: WorkspaceStorageItem): string {
  return item.kind === 'copy' && item.title !== null ? item.title : item.id
}

/**
 * The Manage storage dialog.
 * @param props - whether it is open, how to close it, the translate seat, and the storage operations.
 * @returns the dialog.
 */
export function StorageDialog({ open, onClose, t, load, change }: {
  open: boolean
  onClose: () => void
  t: FilesSectionProps['t']
  load: () => Promise<WorkspaceStorageView>
  change: (request: WorkspaceStorageChange) => Promise<WorkspaceStorageView>
}) {
  const [view, setView] = useState<WorkspaceStorageView | undefined>(undefined)
  const [showTrash, setShowTrash] = useState(false)
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    let live = true
    setView(undefined)
    setShowTrash(false)
    setUnchecked(new Set())
    setFailed(false)
    load().then((next) => { if (live) setView(next) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [open, load])
  const run = (request: WorkspaceStorageChange): void => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    change(request).then(setView, () => { setFailed(true) }).finally(() => { setBusy(false) })
  }
  const selected = useMemo(() => view?.items.filter(item => !unchecked.has(item.id)) ?? [], [view, unchecked])
  const trashBytes = view?.trash.reduce((sum, item) => sum + item.bytes, 0) ?? 0
  const close = (): void => { if (!busy) onClose() }
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
  const footer = showTrash
    ? (
      <>
        <Button variant="outline" disabled={busy} onClick={() => { setShowTrash(false) }}>{t('storage.back')}</Button>
        <Button
          variant="outline"
          className={css.danger}
          disabled={view === undefined || view.trash.length === 0}
          aria-busy={busy || undefined}
          onClick={() => { run({ action: 'empty' }) }}
        >
          {t('storage.emptyTrash')}
        </Button>
      </>
    )
    : (
      <>
        <Button variant="outline" onClick={close}>{t('cancel')}</Button>
        <Button
          variant="outline"
          className={css.danger}
          disabled={selected.length === 0}
          aria-busy={busy || undefined}
          onClick={() => { run({ action: 'trash', ids: selected.map(item => item.id) }) }}
        >
          {t('storage.moveToTrash')}
        </Button>
      </>
    )
  return (
    <Modal open={open} onClose={close} closeLabel={t('close')} title={t(showTrash ? 'storage.trash' : 'storage.manage')} footer={footer}>
      {failed && <p className={css.failed} role="alert">{t('filesSettings.failed')}</p>}
      {view === undefined
        ? !failed && <LoadingBlock label={t('storage.loading')} />
        : showTrash
          ? (
            view.trash.length === 0
              ? <p className={css.empty}>{t('storage.trashEmpty')}</p>
              : (
                <ul className={css.list}>
                  {view.trash.map(item => (
                    <li key={item.id} className={css.trashed}>
                      <span className={css.name} title={item.path}>{item.path}</span>
                      <span className={css.meta}>
                        {byteSize(t, item.bytes)}
                        {' · '}
                        {t('storage.expires', { date: date.format(item.expiresAt) })}
                      </span>
                      <span className={css.actions}>
                        <Button variant="outline" disabled={busy} onClick={() => { run({ action: 'restore', ids: [item.id] }) }}>{t('storage.restore')}</Button>
                        <Button variant="outline" className={css.danger} disabled={busy} onClick={() => { run({ action: 'delete', ids: [item.id] }) }}>{t('storage.delete')}</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              )
          )
          : (
            <>
              {view.items.length === 0 && <p className={css.empty}>{t('storage.empty')}</p>}
              {KINDS.map((kind) => {
                const items = view.items.filter(item => item.kind === kind)
                if (items.length === 0) return null
                return (
                  <section key={kind} className={css.group}>
                    <h3 className={css.heading}>
                      <span>{t(KIND_KEY[kind])}</span>
                      <span className={css.size}>{byteSize(t, items.reduce((sum, item) => sum + item.bytes, 0))}</span>
                    </h3>
                    <ul className={css.list}>
                      {items.map(item => (
                        <li key={item.id}>
                          <label className={css.item}>
                            <input
                              type="checkbox"
                              checked={!unchecked.has(item.id)}
                              disabled={busy}
                              onChange={(event) => {
                                const keep = event.currentTarget.checked
                                setUnchecked((previous) => {
                                  const next = new Set(previous)
                                  if (keep) next.delete(item.id)
                                  else next.add(item.id)
                                  return next
                                })
                              }}
                            />
                            <span className={css.name} title={item.id}>{itemName(item)}</span>
                            <span className={css.size}>{byteSize(t, item.bytes)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
              <button type="button" className={css.trashRow} onClick={() => { setShowTrash(true) }}>
                <span>{t('storage.trash')}</span>
                <span className={css.size}>
                  {t(view.trash.length === 1 ? 'storage.trashCount.one' : 'storage.trashCount.other', { n: view.trash.length, size: byteSize(t, trashBytes) })}
                </span>
              </button>
            </>
          )}
    </Modal>
  )
}

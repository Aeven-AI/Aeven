/**
 * The Manage storage dialog of the Files group: the account's removable folders on the Host, grouped by what they hold,
 * each with its size and a checkbox, a checkbox per group, and **Move to Trash** with the size it frees; and the Trash
 * view, where each trashed folder can be restored or deleted and **Empty Trash** deletes them all.
 */
import { useEffect, useMemo, useState } from 'react'
import type {
  WorkspaceStorageChange, WorkspaceStorageItem, WorkspaceStorageKind, WorkspaceStorageView,
} from '@aeven/api-workspace-controller/client'
import { Button, IconChevronRightOutline14, IconTrashOutline16, LoadingBlock, Modal } from '@aeven/client-ui-primitives'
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

/** The folder of the Aeven folder that holds the Host's copies of the account's project workspaces. */
const PROJECTS_FOLDER = '.aeven-projects'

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

/**
 * A folder's path as two lines: its own name, and the place it lies in, with a project copy's folder named by its
 * Workspace's title, or by the first part of its id once no Workspace has that id.
 * @param path - the path relative to the Aeven folder, with `/` separators.
 * @param title - the Workspace title the Host reported for a copy, if any.
 * @param titles - the account's Workspace titles by id.
 * @returns the name, and the place or null for a folder at the top of the Aeven folder.
 */
function placeOf(path: string, title: string | null, titles: ReadonlyMap<string, string>): { name: string; place: string | null } {
  const parts = path.split('/')
  const name = parts.at(-1) ?? path
  if (parts[0] === PROJECTS_FOLDER && parts[1] !== undefined) {
    // A second copy of one Workspace is `<id>-<n>`; the id itself has five groups.
    const id = parts[1].split('-').slice(0, 5).join('-')
    const project = title ?? titles.get(id) ?? id.slice(0, 8)
    return parts.length === 2 ? { name: project, place: null } : { name, place: [project, ...parts.slice(2, -1)].join(' / ') }
  }
  return { name, place: parts.length > 1 ? parts.slice(0, -1).join(' / ') : null }
}

/** A folder's name over the place it lies in; the full path is the tooltip. */
function FolderText({ path, title, titles }: { path: string; title: string | null; titles: ReadonlyMap<string, string> }) {
  const { name, place } = placeOf(path, title, titles)
  return (
    <span className={css.text} title={path}>
      <span className={css.name}>{name}</span>
      {place !== null && <span className={css.place}>{place}</span>}
    </span>
  )
}

/**
 * The Manage storage dialog.
 * @param props - whether it is open, how to close it, the translate seat, the account's Workspace titles, and the
 *   storage operations.
 * @returns the dialog.
 */
export function StorageDialog({ open, onClose, t, titles, load, change }: {
  open: boolean
  onClose: () => void
  t: FilesSectionProps['t']
  titles: ReadonlyMap<string, string>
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
  const toggle = (items: readonly WorkspaceStorageItem[], keep: boolean): void => {
    setUnchecked((previous) => {
      const next = new Set(previous)
      for (const item of items) {
        if (keep) next.delete(item.id)
        else next.add(item.id)
      }
      return next
    })
  }
  const selected = useMemo(() => view?.items.filter(item => !unchecked.has(item.id)) ?? [], [view, unchecked])
  const selectedBytes = selected.reduce((sum, item) => sum + item.bytes, 0)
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
          {selected.length === 0 ? t('storage.moveToTrash') : t('storage.moveSize', { size: byteSize(t, selectedBytes) })}
        </Button>
      </>
    )
  return (
    <Modal
      open={open}
      onClose={close}
      closeLabel={t('close')}
      title={t(showTrash ? 'storage.trash' : 'storage.manage')}
      footer={footer}
      width="min(480px, 100%)"
    >
      {failed && <p className={css.failed} role="alert">{t('filesSettings.failed')}</p>}
      {view === undefined
        ? !failed && <LoadingBlock label={t('storage.loading')} />
        : showTrash
          ? (
            view.trash.length === 0
              ? <p className={css.empty}>{t('storage.trashEmpty')}</p>
              : (
                <ul className={css.card}>
                  {view.trash.map(item => (
                    <li key={item.id} className={css.trashed}>
                      <span className={css.text} title={item.path}>
                        <span className={css.name}>{placeOf(item.path, null, titles).name}</span>
                        <span className={css.place}>
                          {byteSize(t, item.bytes)}
                          {' · '}
                          {t('storage.expires', { date: date.format(item.expiresAt) })}
                        </span>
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
            <div className={css.groups}>
              {view.items.length === 0 && <p className={css.empty}>{t('storage.empty')}</p>}
              {KINDS.map((kind) => {
                const items = view.items.filter(item => item.kind === kind)
                if (items.length === 0) return null
                const kept = items.filter(item => !unchecked.has(item.id)).length
                return (
                  <section key={kind} className={css.card}>
                    <label className={css.head}>
                      <input
                        type="checkbox"
                        className={css.check}
                        checked={kept === items.length}
                        ref={(input) => { if (input !== null) input.indeterminate = kept > 0 && kept < items.length }}
                        disabled={busy}
                        onChange={(event) => { toggle(items, event.currentTarget.checked) }}
                      />
                      <span className={css.heading}>{t(KIND_KEY[kind])}</span>
                      <span className={css.size}>{byteSize(t, items.reduce((sum, item) => sum + item.bytes, 0))}</span>
                    </label>
                    <ul className={css.list}>
                      {items.map(item => (
                        <li key={item.id}>
                          <label className={css.item}>
                            <input
                              type="checkbox"
                              className={css.check}
                              checked={!unchecked.has(item.id)}
                              disabled={busy}
                              onChange={(event) => { toggle([item], event.currentTarget.checked) }}
                            />
                            <FolderText path={item.id} title={item.title} titles={titles} />
                            <span className={css.size}>{byteSize(t, item.bytes)}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
              <button type="button" className={css.trashRow} onClick={() => { setShowTrash(true) }}>
                <IconTrashOutline16 className={css.trashIcon} />
                <span className={css.heading}>{t('storage.trash')}</span>
                <span className={css.size}>
                  {t(view.trash.length === 1 ? 'storage.trashCount.one' : 'storage.trashCount.other', { n: view.trash.length, size: byteSize(t, trashBytes) })}
                </span>
                <IconChevronRightOutline14 className={css.chevron} />
              </button>
            </div>
          )}
    </Modal>
  )
}

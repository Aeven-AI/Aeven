/**
 * The Earlier versions dialog of a file and of an app, on the popup shell the app's other sheets use: what changed
 * since the chosen version on a stage at the left, and the versions, grouped by day, at the right above Restore.
 * @module
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ClientRemote, SessionId } from '@aeven/api-remotes/client'
import type { WorkspaceFileVersion, WorkspaceHistoryEntry } from '@aeven/api-workspace-files/types'
import { Button, fileGlyph, IconCloseOutline16, Modal, Spinner } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { restoreSiteVersion, siteVersionChanges, siteVersions, type SiteVersion, type SiteVersionChange } from './app-preview.ts'
import { SheetProblem } from './PhoneSheet.tsx'
import { VersionDiff } from './VersionDiff.tsx'
import css from './VersionsDialog.module.css'

/** What the list shows of a version: when the change after it was made, and who made it. */
interface ListedVersion {
  readonly version: string
  readonly at: number
  readonly by: 'agent' | 'editor'
}

/** The versions a dialog lists, while they load and once they are known. */
type VersionList<E> =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly entries: readonly E[] }
  | { readonly status: 'unavailable' }

/**
 * Load the versions a dialog lists, once per `key`, and choose the one `pick` names first.
 * @param key - what the list is of; a change loads it again.
 * @param load - reads the versions, or undefined where the Host keeps none.
 * @param pick - the version chosen first.
 * @returns the list, the chosen version, and the choice.
 */
function useVersions<E extends { readonly version: string }>(
  key: string, load: (signal: AbortSignal) => Promise<readonly E[] | undefined>, pick: (entries: readonly E[]) => E | undefined,
) {
  const [list, setList] = useState<VersionList<E>>({ status: 'loading' })
  const [chosen, setChosen] = useState<E['version'] | null>(null)
  // The latest functions, read when the list loads rather than fixed when the dialog opened.
  const loader = useRef({ load, pick })
  loader.current = { load, pick }
  useEffect(() => {
    const controller = new AbortController()
    void loader.current.load(controller.signal).then((entries) => {
      if (controller.signal.aborted) return
      if (entries === undefined) {
        setList({ status: 'unavailable' })
        return
      }
      setList({ status: 'ready', entries })
      const first = loader.current.pick(entries)
      if (first !== undefined) setChosen(first.version)
    }, () => { if (!controller.signal.aborted) setList({ status: 'unavailable' }) })
    return () => { controller.abort() }
  }, [key])
  return { list, chosen, setChosen }
}

/**
 * Read what the chosen version holds. A read that fails is told once, after which the stage is empty and choosing a
 * version, also the same one, reads again.
 * @param key - what the versions are of.
 * @param chosen - the chosen version, null until the list is known.
 * @param read - reads a version; undefined where the Host does not hold it.
 * @returns the version once read, whether it is being read, whether its failure is to be told, and the answers to that.
 */
function useVersionContent<V extends string, T>(
  key: string, chosen: V | null, read: (version: V, signal: AbortSignal) => Promise<T | undefined>,
) {
  const [content, setContent] = useState<{ readonly version: V; readonly value: T } | null>(null)
  const [failure, setFailure] = useState<'untold' | 'told' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const reader = useRef(read)
  reader.current = read
  useEffect(() => {
    if (chosen === null) return undefined
    const controller = new AbortController()
    setFailure(null)
    const settle = (value: T | undefined): void => {
      if (controller.signal.aborted) return
      if (value === undefined) setFailure('untold')
      else setContent({ version: chosen, value })
    }
    void reader.current(chosen, controller.signal).then(settle, () => { settle(undefined) })
    return () => { controller.abort() }
  }, [key, chosen, attempt])
  const shown = content !== null && content.version === chosen ? content : null
  return {
    shown,
    loading: shown === null && failure === null,
    failed: failure === 'untold',
    dismiss: () => { setFailure('told') },
    again: () => { if (shown === null && failure !== null) setAttempt(count => count + 1) },
  }
}

/**
 * The versions under the day each was kept on, in the order given, the days named in the app's language.
 * @param entries - the versions, newest first.
 * @param t - the pane's translations.
 * @returns the days, each with its heading and versions.
 */
function byDay<E extends ListedVersion>(entries: readonly E[], t: TranslateNS<'sidebarFiles'>): Array<{ day: string; label: string; entries: E[] }> {
  const now = new Date()
  const today = now.toDateString()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()
  const days: Array<{ day: string; label: string; entries: E[] }> = []
  for (const entry of entries) {
    const when = new Date(entry.at)
    const day = when.toDateString()
    const last = days.at(-1)
    if (last?.day === day) {
      last.entries.push(entry)
      continue
    }
    const label = day === today
      ? t('history.today')
      : day === yesterday
        ? t('history.yesterday')
        : when.toLocaleDateString(document.documentElement.lang || undefined, {
          weekday: 'long', month: 'long', day: 'numeric', ...when.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' },
        })
    days.push({ day, label, entries: [entry] })
  }
  return days
}

/**
 * The frame of the dialog: the chosen version's changes, the versions by day, and Close and Restore. Where no version
 * is kept it is the app's small dialog saying so.
 * @param props - the list, the choice, whether Restore shows, is enabled and is running, and the stage.
 * @returns the dialog.
 */
function VersionsModal<E extends ListedVersion>({
  name, list, chosen, restorable, restoreDisabled, restoring = false, t, onChoose, onRestore, onClose, children,
}: {
  name: string
  list: VersionList<E>
  chosen: E['version'] | null
  restorable: boolean
  restoreDisabled: boolean
  restoring?: boolean | undefined
  t: TranslateNS<'sidebarFiles'>
  onChoose: (version: E['version']) => void
  onRestore: () => void
  onClose: () => void
  children: ReactNode
}) {
  const title = t('history.title', { name })
  const stage = useRef<HTMLDivElement>(null)
  const days = useMemo(() => list.status === 'ready' ? byDay(list.entries, t) : [], [list, t])
  const picked = useRef<HTMLButtonElement>(null)
  // Another version's changes are read from their start, and the version itself shows in the list, which may open on
  // one further down.
  useEffect(() => {
    if (stage.current !== null) stage.current.scrollTop = 0
    picked.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [chosen])
  if (list.status === 'unavailable' || (list.status === 'ready' && list.entries.length === 0)) {
    return (
      <Modal
        open
        onClose={onClose}
        closeLabel={t('edit.close')}
        title={title}
        description={list.status === 'unavailable' ? t('history.unavailable') : t('history.none')}
        footer={<Button variant="primary" onClick={onClose}>{t('edit.close')}</Button>}
      />
    )
  }
  return (
    <Modal open headless onClose={onClose} title={title} width="min(1080px, 100%)" className={css.card ?? ''}>
      <div className={css.sheet}>
        <header className={css.header}>
          <h2 className={css.title}>{title}</h2>
          <button type="button" className={css.close} aria-label={t('edit.close')} onClick={onClose}>
            <IconCloseOutline16 size={14} />
          </button>
        </header>
        <div className={css.versions}>
          {days.map(({ day, label, entries }) => (
            <section key={day} className={css.day}>
              <h3 className={css.dayName}>{label}</h3>
              <ul className={css.list} aria-label={label}>
                {entries.map(entry => (
                  <li key={entry.version}>
                    <button
                      ref={entry.version === chosen ? picked : undefined}
                      type="button"
                      className={css.version}
                      aria-pressed={entry.version === chosen}
                      onClick={() => { onChoose(entry.version) }}
                    >
                      <span className={css.time}>{new Date(entry.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
                      {' '}
                      <span className={css.author}>{t(entry.by === 'agent' ? 'history.beforeAgent' : 'history.beforeYou')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div className={css.stage}>
          <div ref={stage} className={css.changes}>
            {list.status === 'loading' ? <StageLoading t={t} /> : children}
          </div>
        </div>
        <footer className={css.footer}>
          {/* Close is the primary choice when it is the only one, as when the file is read-only. */}
          <Button variant={restorable ? 'outline' : 'primary'} onClick={onClose}>{t('edit.close')}</Button>
          {restorable && (
            <Button variant="primary" className={css.restore} busy={restoring} disabled={restoreDisabled} onClick={() => { if (!restoring) onRestore() }}>
              {t('history.restore')}
            </Button>
          )}
        </footer>
      </div>
    </Modal>
  )
}

/** The stage while its version loads. */
const StageLoading = ({ t }: { readonly t: TranslateNS<'sidebarFiles'> }): ReactNode => (
  <div className={css.stageNote} role="status" aria-label={t('history.loading')}><Spinner /></div>
)

/**
 * The earlier versions the Host kept of one file, the changes since the chosen one, and Restore, which puts that
 * version back as an edit.
 * @param props - the file, its text now, which version to choose first, whether it can be written, and the choices.
 * @returns the dialog.
 */
export function HistoryDialog({ sessionId, path, name, current, prefer, writable, remote, t, onClose, onRestore }: {
  sessionId: string
  path: string
  name: string
  current: string
  prefer: 'latest' | 'agent'
  writable: boolean
  remote: ClientRemote
  t: TranslateNS<'sidebarFiles'>
  onClose: () => void
  onRestore: (text: string) => void
}) {
  const { list, chosen, setChosen } = useVersions<WorkspaceHistoryEntry>(
    `${sessionId}\0${path}\0${prefer}`,
    async (signal) => {
      const result = await remote.workspaceFiles.fileHistory(sessionId as SessionId, path, signal)
      return result.ok && result.value.available ? result.value.entries : undefined
    },
    entries => prefer === 'agent' ? entries.find(entry => entry.by === 'agent') ?? entries[0] : entries[0],
  )
  const { shown, loading, failed, dismiss, again } = useVersionContent<WorkspaceFileVersion, string>(
    `${sessionId}\0${path}`, chosen,
    async (version, signal) => {
      const result = await remote.workspaceFiles.historyVersion(sessionId as SessionId, path, version, signal)
      return result.ok ? result.value.text : undefined
    },
  )
  return (
    <>
      {/* Escape reaches every open dialog, so this one stays while the error dialog stands over it. */}
      <VersionsModal
        name={name} list={list} chosen={chosen} restorable={writable} restoreDisabled={shown === null} t={t}
        onChoose={(version) => { if (version === chosen) again(); else setChosen(version) }}
        onClose={() => { if (!failed) onClose() }} onRestore={() => { if (shown !== null) onRestore(shown.value) }}
      >
        {shown === null
          ? loading && <StageLoading t={t} />
          : shown.value === current
            ? <p className={css.stageNote}>{t('history.same')}</p>
            : <VersionDiff key={shown.version} place={name} before={shown.value} now={current} t={t} />}
      </VersionsModal>
      {failed && <SheetProblem problem={t('publish.failed')} onRead={dismiss} t={t} />}
    </>
  )
}

/**
 * The earlier versions the Host kept of an app's folder, the text files the chosen one holds otherwise than the folder
 * now, and Restore, which puts the whole folder back as that version holds it.
 * @param props - the app's page, its name, and the choices.
 * @returns the dialog.
 */
export function AppVersionsDialog({ sessionId, path, name, t, onClose, onRestored }: {
  sessionId: string
  path: string
  name: string
  t: TranslateNS<'sidebarFiles'>
  onClose: () => void
  onRestored: () => void
}) {
  const { list, chosen, setChosen } = useVersions<SiteVersion>(
    `${sessionId}\0${path}`, signal => siteVersions(sessionId, path, signal), entries => entries[0],
  )
  const { shown, loading, failed: unread, dismiss, again } = useVersionContent<string, readonly SiteVersionChange[]>(
    `${sessionId}\0${path}`, chosen, (version, signal) => siteVersionChanges(sessionId, path, version, signal),
  )
  const [restoring, setRestoring] = useState(false)
  const [failed, setFailed] = useState(false)
  const restore = (): void => {
    if (chosen === null) return
    setRestoring(true)
    void restoreSiteVersion(sessionId, path, chosen).then((restored) => {
      setRestoring(false)
      if (restored) onRestored()
      else {
        console.error(`ui-sidebar-files: the Host refused to restore ${path}`)
        setFailed(true)
      }
    }, (error: unknown) => {
      setRestoring(false)
      setFailed(true)
      console.error('ui-sidebar-files: restoring the version failed', error)
    })
  }
  return (
    <>
      {/* Escape reaches every open dialog, so this one stays while the error dialog stands over it. */}
      <VersionsModal
        name={name} list={list} chosen={chosen} restorable restoreDisabled={chosen === null} restoring={restoring} t={t}
        onChoose={(version) => { if (version === chosen) again(); else setChosen(version) }}
        onClose={() => { if (!failed && !unread) onClose() }} onRestore={restore}
      >
        {shown === null
          ? loading && <StageLoading t={t} />
          : shown.value.length === 0
            ? <p className={css.stageNote}>{t('history.noText')}</p>
            : shown.value.map(file => (
              <VersionDiff
                key={`${shown.version}\0${file.place}`} place={file.place} glyph={fileGlyph(file.place)} before={file.before ?? ''} now={file.now ?? ''} t={t}
              />
            ))}
      </VersionsModal>
      {(failed || unread) && <SheetProblem problem={t('publish.failed')} onRead={() => { if (failed) setFailed(false); else dismiss() }} t={t} />}
    </>
  )
}

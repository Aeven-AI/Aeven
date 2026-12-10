/**
 * The Session search control, seated at the leading edge of the sidebar
 * shell's header row. It opens the search popup (SearchDialog.tsx) and leaves
 * the session list below untouched: the popup lists recent Sessions and search
 * results itself and opens the one chosen.
 *
 * In the desktop app (the preload marks the document `data-avn-desktop`) Back
 * and Forward controls follow it: the window has no browser toolbar, and
 * Sessions and surfaces are history entries, so they step through those. A
 * browser tab keeps its own toolbar and gets neither.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import clsx from 'clsx'
import {
  IconLucideChevronLeft, IconLucideChevronRight, IconLucideSearch, Tooltip, useDialogMotion,
} from '@aeven/client-ui-primitives'
import type { WorkspaceHeaderSearchProps } from '../contract/slots.ts'
import { SearchDialog } from './SearchDialog.tsx'
import css from '../HeaderActions.module.css'

/**
 * Subscribe to the window's history position changes.
 * @param notify - called after each same-document or cross-document entry change.
 * @returns the unsubscribe function.
 */
function subscribeHistory(notify: () => void): () => void {
  window.navigation.addEventListener('currententrychange', notify)
  return () => { window.navigation.removeEventListener('currententrychange', notify) }
}

/**
 * The desktop window's Back and Forward controls, each disabled at its end of
 * the history.
 * @param props - the seat's localized copy.
 * @returns the two controls.
 */
function HistoryControls({ t }: Pick<WorkspaceHeaderSearchProps, 't'>) {
  const canGoBack = useSyncExternalStore(subscribeHistory, () => window.navigation.canGoBack)
  const canGoForward = useSyncExternalStore(subscribeHistory, () => window.navigation.canGoForward)
  return (
    <>
      <Tooltip label={t('nav.back')} side="bottom" anchor="icon" disabled={!canGoBack}>
        <button
          type="button"
          className={clsx(css.action, css.history)}
          aria-label={t('nav.back')}
          disabled={!canGoBack}
          onClick={() => { window.history.back() }}
        >
          <IconLucideChevronLeft />
        </button>
      </Tooltip>
      <Tooltip label={t('nav.forward')} side="bottom" anchor="icon" disabled={!canGoForward}>
        <button
          type="button"
          className={clsx(css.action, css.history)}
          aria-label={t('nav.forward')}
          disabled={!canGoForward}
          onClick={() => { window.history.forward() }}
        >
          <IconLucideChevronRight />
        </button>
      </Tooltip>
    </>
  )
}

/**
 * Render the header's search control and, while open, its popup.
 * @param props - global data hooks, injected search actions, and the seat's localized copy.
 * @returns the search control element tree.
 */
export function WorkspaceHeaderSearch({
  useSessions, useSessionPendingInteraction, useWorkspaces, open, searchSessions, searchResultLimit, t,
}: WorkspaceHeaderSearchProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const dialogMotion = useDialogMotion(dialogOpen, panel)
  const wasOpen = useRef(dialogOpen)
  const close = useCallback(() => { setDialogOpen(false) }, [])
  // Restore after the close commit, when the popup can no longer own focus.
  useEffect(() => {
    if (wasOpen.current && !dialogOpen) trigger.current?.focus()
    wasOpen.current = dialogOpen
  }, [dialogOpen])
  // The preload sets the marker before the client boots, so it never changes.
  const [desktop] = useState(() => document.documentElement.dataset['avnDesktop'] !== undefined)

  return (
    <>
      <Tooltip label={t('search')} side="bottom" anchor="icon" disabled={dialogOpen}>
        <button
          ref={trigger}
          type="button"
          className={clsx(css.action, css.leading)}
          aria-label={t('search.sessions.aria')}
          aria-haspopup="dialog"
          aria-expanded={dialogOpen}
          onClick={() => { setDialogOpen(true) }}
        >
          <IconLucideSearch />
        </button>
      </Tooltip>
      {desktop && <HistoryControls t={t} />}
      {dialogMotion.present && (
        <SearchDialog
          useSessions={useSessions}
          useSessionPendingInteraction={useSessionPendingInteraction}
          useWorkspaces={useWorkspaces}
          open={open}
          searchSessions={searchSessions}
          searchResultLimit={searchResultLimit}
          t={t}
          onClose={close}
          motion={dialogMotion}
          panelRef={panel}
        />
      )}
    </>
  )
}

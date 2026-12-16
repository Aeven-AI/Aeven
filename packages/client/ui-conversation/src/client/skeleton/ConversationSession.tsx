/** Strict per-session header/body content inserted into the resident conversation layout. */

import { memo, useEffect, useState, type ReactNode } from 'react'
import type {
  ConversationSessionHeaderSlotProps, ConversationSessionSlotProps,
} from '../contract/slots.ts'
import { resolveActiveView } from '../view-selection.ts'
import { takeIncomingPrompt } from '../input/incoming-prompt.ts'
import { NavigationOptions } from './NavigationOptions.tsx'
import css from './ConversationRoot.module.css'

/** The Share chat row's answer where the chat cannot be shared. */
const NOT_SHAREABLE = (): Promise<boolean> => Promise.resolve(false)

/** Full props composed from the strict session body contract. */
export type ConversationSessionProps = ConversationSessionSlotProps

/** Full props composed from the strict session header contract. */
export type ConversationSessionHeaderProps = ConversationSessionHeaderSlotProps

/**
 * Renders the Session header's seats into the resident header shell: the band's
 * options control, the lineage mark, and the contributed actions.
 * ConversationRoot owns the `<header>` element so it stays mounted across
 * Session switches; this slot fills the row and may remount with the Session
 * while that shell does not.
 * @param props - composed slot props (Session store, View roster, locale, and render share).
 * @returns the header row.
 */
export function ConversationSessionHeader({
  sessionId, useSessions, useConversationViews, useSelectedView, useMoveTargets, useStore,
  useArchivedSessionIds, useTrashedSessionIds, renderSlot, renameSession, forkSession, exportSession, deleteSession, archiveSession,
  moveSession, devicePlacement, continueOn, historySetting, shareHistory, shareChat, selectView, t,
}: ConversationSessionHeaderProps) {
  const displayTitle = useSessions(state => state.byId[sessionId]?.displayTitle)
  const blank = useSessions(state => state.byId[sessionId]?.blank) ?? true
  const untitled = useSessions(state => state.byId[sessionId]?.title === undefined)
  const archived = useArchivedSessionIds(ids => ids.includes(sessionId))
  const trashed = useTrashedSessionIds(ids => ids.includes(sessionId))
  const views = useConversationViews(value => value)
  const selectedView = useSelectedView(value => value)
  const moveTargets = useMoveTargets(value => value)
  const running = useSessions(state => state.byId[sessionId]?.running) ?? false
  const storedView = useStore(s => s.view)
  // The resolved View is what the reader is looking at; the stored preference
  // answers before the Session's binding has activated one.
  const activeId = selectedView?.id ?? resolveActiveView(views, storedView)?.id
  const title = displayTitle ?? sessionId
  // A blank Session has nothing to rename, fork, delete or archive. Rename also
  // waits while a running Session is still getting its first title, which
  // would replace the name the reader gives it.
  const renameRow = renameSession === undefined || blank || (untitled && running)
    ? undefined
    : () => { renameSession(title) }
  return (
    <div className={css.titleRow}>
      <div className={css.headerActions}>
        {/* Leads the cluster: the bar's padding clears the fold control, so the
            control stands beside the toggle that folds the column, ahead of
            everything the Session itself contributes. */}
        <NavigationOptions
          views={views}
          activeId={activeId}
          onSelect={selectView}
          onRename={renameRow}
          onFork={blank ? undefined : forkSession}
          onExport={exportSession}
          onDelete={deleteSession === undefined || blank ? undefined : () => { deleteSession(title) }}
          deleteForever={trashed}
          onArchive={archiveSession === undefined || blank || archived || trashed ? undefined : archiveSession}
          moveTargets={moveSession === undefined ? [] : moveTargets}
          moveDisabled={running}
          onMove={moveSession ?? (() => {})}
          devicePlacement={devicePlacement}
          onContinueOn={continueOn}
          historySetting={historySetting}
          onShareHistory={shareHistory}
          // A blank chat has nothing to share yet.
          shareable={shareChat === undefined || blank ? NOT_SHAREABLE : shareChat.shareable}
          onShare={() => { shareChat?.open(title) }}
          t={t}
        />
        <HeaderPills>
          {renderSlot(
            'conversation.session.header.lineage',
            { lineageSessionId: sessionId, displayTitle: title },
            { fallback: null },
          )}
          {renderSlot('conversation.session.header.actions', {})}
        </HeaderPills>
      </div>
    </div>
  )
}

/**
 * The agent and job pills as one strip that scrolls sideways when the bar is
 * too narrow for them, so they never run under the corner dock. Each end that
 * has a pill scrolled past it fades, the way the Files pane's path strip does.
 * @param props.children - the lineage and actions seats.
 * @returns the strip.
 */
function HeaderPills({ children }: { readonly children: ReactNode }) {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null)
  const [fadeLeft, setFadeLeft] = useState(false)
  const [fadeRight, setFadeRight] = useState(false)

  useEffect(() => {
    if (strip === null) return undefined
    const measure = (): void => {
      setFadeLeft(strip.scrollLeft > 1)
      setFadeRight(strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1)
    }
    // A pill's label grows ("1 agent" to "12 agents") without the strip
    // resizing, so each pill is observed too, and pills that mount later join.
    // The guard keeps the strip usable where `ResizeObserver` is absent, which
    // is how jsdom runs; there the fades follow scrolls and added pills only.
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    const observeAll = (): void => {
      if (resize !== null) {
        resize.disconnect()
        resize.observe(strip)
        for (const pill of strip.children) resize.observe(pill)
      }
      measure()
    }
    const mutation = new MutationObserver(observeAll)
    mutation.observe(strip, { childList: true })
    strip.addEventListener('scroll', measure, { passive: true })
    observeAll()
    return () => {
      mutation.disconnect()
      resize?.disconnect()
      strip.removeEventListener('scroll', measure)
    }
  }, [strip])

  const fade = fadeLeft ? (fadeRight ? 'both' : 'left') : fadeRight ? 'right' : undefined
  return (
    <div ref={setStrip} className={css.headerPills} data-fade={fade}>
      {children}
    </div>
  )
}

/**
 * Renders the active Session view inside the resident scrollport and keeps
 * the input draft mirrored while blank Hero chrome is visible.
 * @param props - Strict Session input/store, view ledger, and render shares.
 * @returns the active view area, or null while the Session remains blank.
 */
/** Isolate draft seeding & mirroring so keystrokes never re-render the ConversationSession view tree. */
const DraftMirrorSync = memo(function DraftMirrorSync({
  useInput, inputActions, useStore, actions, bindDraftMirror,
}: Pick<ConversationSessionProps, 'useInput' | 'inputActions' | 'useStore' | 'actions' | 'bindDraftMirror'>) {
  const inputEmpty = useInput(s => s.draft === '')
  const storedDraft = useStore(s => s.draft)
  useEffect(() => {
    if (inputEmpty && storedDraft !== '') inputActions.setDraft(storedDraft)
    const unmirror = bindDraftMirror(actions.setDraft)
    return () => { unmirror() }
    // Mount-only (deps pinned to inputActions): later store writes come from
    // the machine mirror, not this seed effect.
  }, [inputActions])
  return null
})

export function ConversationSession({
  sessionId, useSession, useSessions, useConversation, useConversationViews, useInput, inputActions, useStore, actions,
  renderSlot, bindDraftMirror,
}: ConversationSessionProps) {
  const tabs = useConversationViews(value => value)
  const selectedId = useStore(s => s.view)
  const active = resolveActiveView(tabs, selectedId)
  const blank = useSession(s => s.blank)
  const awaitingFirstTurn = useSession(s => s.awaitingFirstTurn)
  const running = useSession(s => s.running)
  const promptAttempted = useSession(s => s.promptAttempted)
  const hasActiveTargets = useConversation(s => s.activeTargets.size > 0)
  // The list's fact, as the Hero reads it: a Session snapshot still loading its
  // history also reports blank.
  const listBlank = useSessions(s => s.byId[sessionId]?.blank) === true

  // A message a link handed the chat is the first message of the blank Session
  // it opens on; it waits in storage while the selected Session has history.
  useEffect(() => {
    if (!listBlank || promptAttempted) return
    const incoming = takeIncomingPrompt()
    if (incoming === undefined) return
    inputActions.setDraft(incoming)
    inputActions.submit()
  }, [listBlank, promptAttempted, inputActions])

  const phaseBlank = !(hasActiveTargets || (!blank && !awaitingFirstTurn) || running) && !promptAttempted
  const mirror = (
    <DraftMirrorSync
      useInput={useInput}
      inputActions={inputActions}
      useStore={useStore}
      actions={actions}
      bindDraftMirror={bindDraftMirror}
    />
  )
  if (blank && phaseBlank) return mirror
  return (
    <div className={css.viewArea}>
      {mirror}
      {active !== undefined && renderSlot('conversation.view', {}, { only: active.id })}
    </div>
  )
}

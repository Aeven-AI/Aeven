/**
 * Follow the document's visibility. A hidden page is not watched by anyone, so an outage there is not counted.
 * @returns whether the page is visible; true where the runtime has no document visibility.
 */
function usePageVisible(): boolean {
  const read = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  const [visible, setVisible] = useState(read)
  useEffect(() => {
    const update = (): void => { setVisible(read()) }
    document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update) }
  }, [])
  return visible
}

/**
 * Settings shell root: the connection toast, the sidebar-foot spacing row,
 * and the centered modal panel (figma 501:29947, 1080x700) with the section
 * nav rail, which becomes a horizontal tab strip under the title row on
 * narrow viewports. The shell is
 * a pure composition face — every piece of text (panel title, close label,
 * sections) arrives from registrants through slots; accessible names resolve to
 * that content (dialog: aria-labelledby the title node; close: visually-hidden
 * slot text). No trigger sits in the sidebar: the panel opens on a
 * `settings/open` request from another surface.
 *
 * Whether the panel is open, and which section it shows, is the address bar's
 * state (`#!/settings/<section>`), read through the bound address hook and
 * moved through the injected commands: a nav click addresses the section the
 * reader picked, so each tab is a history entry and a link. The onboarding
 * coordinator mounts exactly one ordered registrant while the sessions-derived
 * empty-Hero fact is active. Visible dialog chrome belongs to the step, so a
 * mounted-but-deciding step paints nothing here.
 */
import { memo, startTransition, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  ConnectionIndicator,
  IconCloseOutline16, IconCreditCardOutline16, IconDataOutline16, IconEnhanceOutline16,
  IconRefreshOutline16, IconLucidePlug, IconLucideScrollText, IconLucideWaypoints,
  IconSettingsOutline16, IconThinkOutline16, IconUserOutline16, Tabs, useDialogMotion,
} from '@aeven/client-ui-primitives'
import type { ConnectionIndicatorState, DialogMotion } from '@aeven/client-ui-primitives'
import type { SettingsKey } from './locales.ts'
import type { SettingsRootComponentProps, SettingsSectionRow } from './shell-contract.ts'
import { useSheetMotion } from './sheetMotion.ts'
import css from './SettingsRoot.module.css'

const RECOVERY_CONFIRMATION_MS = 2_000

/**
 * How long a visible page stays quietly not-connected before the indicator says so. A phone drops the socket every
 * time the reader switches apps and reconnects within a few seconds of returning, and a Host restart takes longer;
 * announcing that blip as an outage, then as a recovery, reads as a fault the reader has to act on.
 */
const OUTAGE_GRACE_MS = 60_000

/**
 * Sections the nav shows as one entry. The entry sits where its first
 * registered member would, opens that member, and lists its members in nav
 * order. Ids absent here are entries of their own.
 */
const NAV_GROUPS: readonly { id: string; label: SettingsKey; members: readonly string[] }[] = [
  { id: 'account', label: 'group.account', members: ['account', 'sync'] },
  { id: 'connectors', label: 'group.connectors', members: ['connectors', 'all-connectors'] },
]

/** One nav entry: a group of registered sections, or a single section. */
interface NavEntry {
  id: string
  label: string
  /** Members in nav order; the first is the one the entry opens. */
  sections: readonly [SettingsSectionRow, ...SettingsSectionRow[]]
}

/**
 * Fold the ordered section rows into nav entries.
 * @param rows - registered sections in nav order.
 * @param t - the settings dictionary, for group labels.
 * @returns entries in nav order, each holding at least one section.
 */
function navEntries(rows: readonly SettingsSectionRow[], t: SettingsRootComponentProps['t']): NavEntry[] {
  const entries: NavEntry[] = []
  const emitted = new Set<string>()
  for (const row of rows) {
    const group = NAV_GROUPS.find(candidate => candidate.members.includes(row.id))
    if (group === undefined) {
      entries.push({ id: row.id, label: row.label, sections: [row] })
      continue
    }
    if (emitted.has(group.id)) continue
    emitted.add(group.id)
    const rest = rows.filter(candidate => candidate !== row && group.members.includes(candidate.id))
    entries.push({ id: group.id, label: t(group.label), sections: [row, ...rest] })
  }
  return entries
}

/** Nav glyph by entry id; unknown ids fall back to the settings gear. */
function navIcon(id: string) {
  if (id === 'account') return <IconUserOutline16 className={css.navIcon} size={16} />
  if (id === 'models') return <IconDataOutline16 className={css.navIcon} size={16} />
  if (id === 'personalization') return <IconEnhanceOutline16 className={css.navIcon} size={16} />
  if (id === 'plugins') return <span className={css.navIcon}><IconLucidePlug /></span>
  if (id === 'grok-build') return <IconCreditCardOutline16 className={css.navIcon} size={16} />
  if (id === 'memory') return <IconThinkOutline16 className={css.navIcon} size={16} />
  if (id === 'sync') return <IconRefreshOutline16 className={css.navIcon} size={16} />
  // Lucide glyphs are drawn on the stock canvas, which the seat sizes.
  if (id === 'connectors') return <span className={css.navIcon}><IconLucideWaypoints /></span>
  if (id === 'skills') return <span className={css.navIcon}><IconLucideScrollText /></span>
  return <IconSettingsOutline16 className={css.navIcon} size={16} />
}

/**
 * Run a callback once the page has a quiet moment.
 * @param run - the work to run.
 * @returns a cancel function.
 */
function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: 1000 })
    return () => { cancelIdleCallback(id) }
  }
  // WebKit has no requestIdleCallback; a timer still yields to the paint and input queued before it.
  const id = setTimeout(run, 50)
  return () => { clearTimeout(id) }
}

/** One opened section. It renders for its own changes only: opening another tab leaves the rest of them as they are. */
const SectionPane = memo(function SectionPane({ id, active, shown, detail, renderSlot, onSelect, onClose }: {
  id: string
  active: boolean
  shown: boolean
  detail: string | undefined
  renderSlot: SettingsRootComponentProps['renderSlot']
  onSelect: (id: string, detail?: string) => void
  onClose: () => void
}) {
  const showDetail = useCallback((page?: string) => { onSelect(id, page) }, [id, onSelect])
  return (
    <div className={active ? css.paneActive : css.pane}>
      {renderSlot('settings.section', { close: onClose, shown, detail, showDetail }, { only: id })}
    </div>
  )
})

type PanelProps = {
  /** Whether the panel shows; a closed panel stays mounted and hidden, so its sections keep what they read. */
  shown: boolean
  rows: readonly SettingsSectionRow[]
  renderSlot: SettingsRootComponentProps['renderSlot']
  activeId: string | undefined
  /** Page inside the addressed section; it applies only while that section is the one shown. */
  detail: string | undefined
  onSelect: (id: string, detail?: string) => void
  onClose: () => void
  t: SettingsRootComponentProps['t']
  /** The root's dialog motion, which keeps the panel mounted through its leave animation. */
  motion: DialogMotion
  /** The panel, read by the root's motion when it starts leaving. */
  panelRef: RefObject<HTMLDivElement>
}

/**
 * The modal layer: full-viewport mask + centered panel, portaled to
 * `document.body` so it paints above the shell's corner controls and stays
 * visible while the sidebar that hosts the trigger is collapsed. Close paths:
 * the header button, document-level Escape (mounted only while open, so
 * the listener lifetime is the panel's), and on a narrow viewport, where the
 * panel is a full-screen sheet under a grabber pill, a swipe down
 * ({@link useSheetMotion}); a click on the mask leaves it open.
 * It renders for its own changes only: the sidebar around the root opens and closes without it.
 */
const SettingsPanel = memo(function SettingsPanel({
  shown, rows, renderSlot, activeId, detail: addressedDetail, onSelect, onClose, t, motion, panelRef,
}: PanelProps) {
  // Entries can unmount underneath the requested id, so the render-time
  // projection falls back to the first row when the id is gone.
  const active = rows.find(r => r.id === activeId)?.id ?? rows[0]?.id
  const detail = active === activeId ? addressedDetail : undefined
  const showDetail = useCallback((page?: string) => { if (active !== undefined) onSelect(active, page) }, [active, onSelect])
  const titleId = useId()
  const entries = navEntries(rows, t)
  const activeEntry = entries.find(entry => entry.sections.some(section => section.id === active))

  // The addressed section mounts first; once the page is quiet, the others mount hidden one at a time, so their
  // reads run in the background. A mounted section stays mounted, while the panel is closed too: its wrapper keeps
  // that section's own state (scroll, query, expanded rows) together with the data it already read, so opening a
  // tab again shows it at once and only the section's own live updates change it.
  const [mounted, setMounted] = useState<readonly string[]>(active === undefined ? [] : [active])
  useEffect(() => {
    if (active === undefined) return
    setMounted(previous => previous.includes(active) ? previous : [...previous, active])
  }, [active])
  const nextToMount = rows.find(row => !mounted.includes(row.id))?.id
  useEffect(() => {
    if (nextToMount === undefined) return
    // A transition draws in slices, so a press that comes meanwhile is answered first.
    const mount = (previous: readonly string[]): readonly string[] => previous.includes(nextToMount) ? previous : [...previous, nextToMount]
    return whenIdle(() => { startTransition(() => { setMounted(mount) }) })
  }, [nextToMount])

  useEffect(() => {
    if (!shown) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose, shown])

  useSheetMotion(panelRef, shown, motion.leaving, onClose)

  // Entering the dialog focuses the close button; the root restores its trigger on close.
  const closeButton = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { if (shown) closeButton.current?.focus() }, [shown])

  // The narrow-viewport tab strip scrolls horizontally, so a section opened
  // by id (onboarding's openSection) can start outside it.
  const navList = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!shown) return
    // `inline: 'start'` rests the active tab on the content inset, so its label shares the heading's left edge.
    navList.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'start' })
  }, [active, shown])

  // The section scrolls under `no-scrollbar`, so no bar draws and no engine
  // takes width out of the section's right inset; what the padding gives back
  // is therefore already 0. The measurement stays the one place that decides
  // it, so the inset remains one page inset from the panel edge without
  // asserting a bar width the sheet no longer reserves.
  const options = useRef<HTMLDivElement | null>(null)
  const optionsBody = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const scroller = options.current
    if (scroller === null) return
    const sync = () => {
      scroller.style.setProperty('--avn-settings-scrollbar', `${scroller.offsetWidth - scroller.clientWidth}px`)
    }
    const observer = new ResizeObserver(sync)
    observer.observe(scroller)
    const body = optionsBody.current
    if (body !== null) observer.observe(body)
    return () => { observer.disconnect() }
  }, [])

  return createPortal((
    <div {...motion.root} className={clsx(css.overlay, motion.root.className, !shown && css.closed)} role="presentation">
      <div {...motion.mask} className={clsx(css.mask, motion.mask.className)} aria-hidden="true" />
      <div
        {...motion.dialog}
        ref={panelRef}
        className={clsx(css.panel, motion.dialog.className)}
        // A closed panel is no dialog: surfaces that wait for a page without one look for this role.
        role={shown ? 'dialog' : undefined}
        aria-modal={shown ? 'true' : undefined}
        aria-labelledby={titleId}
      >
        <div className={css.grabber} aria-hidden="true" />
        <nav className={css.nav}>
          <div className={css.navTitle} id={titleId}>{renderSlot('settings.header', {})}</div>
          <div className={css.navTabs}>
            <div ref={navList} className={css.navList}>
              {entries.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  className={clsx(css.navCell, entry === activeEntry && css.active)}
                  aria-current={entry === activeEntry ? 'true' : undefined}
                  onClick={() => { onSelect(entry.sections[0].id) }}
                >
                  {navIcon(entry.id)}
                  <span className={css.navLabel}>{entry.label}</span>
                </button>
              ))}
            </div>
          </div>
        </nav>
        <div className={css.content}>
          <div className={css.header}>
            {/* A page inside a section leads the header with its back control instead. */}
            {detail === undefined && activeEntry !== undefined && activeEntry.sections.length > 1 && (
              <div className={css.groupTabs}>
                <Tabs
                  variant="pill"
                  label={activeEntry.label}
                  items={activeEntry.sections.map(section => ({ id: section.id, label: section.label }))}
                  activeId={active}
                  onSelect={(id) => { onSelect(id) }}
                />
              </div>
            )}
            <div className={css.headerEnd} data-page-open={detail === undefined ? undefined : ''}>
              <div className={css.actions} data-page-open={detail === undefined ? undefined : ''}>{renderSlot('settings.action', { section: active, detail, showDetail })}</div>
              <button ref={closeButton} type="button" className={css.close} onClick={onClose}>
                <IconCloseOutline16 size={14} />
                <span className={css.hiddenLabel}>{renderSlot('settings.close', {})}</span>
              </button>
            </div>
          </div>
          <div className={css.optionsFrame}>
            <div ref={options} className={clsx(css.options, 'no-scrollbar')}>
              <div ref={optionsBody}>
                {mounted.map(id => (
                  <SectionPane
                    key={id}
                    id={id}
                    active={id === active}
                    shown={shown && id === active}
                    detail={id === active ? detail : undefined}
                    renderSlot={renderSlot}
                    onSelect={onSelect}
                    onClose={onClose}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  ), document.body)
})

/**
 * Render the connection toast, the sidebar-foot spacing row, and the settings panel.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the settings shell element tree.
 */
export function SettingsRoot(props: SettingsRootComponentProps) {
  const {
    wide, reconnect, show, close, useConnectionState, useSections, useSettingsAddress, useOnboardingSteps,
    useSessions, renderSlot, t,
  } = props
  const address = useSettingsAddress(address => address)
  const open = address !== undefined
  const panelRef = useRef<HTMLDivElement>(null)
  const motion = useDialogMotion(open, panelRef)
  // The leaving panel keeps showing the section it was on.
  const [lastAddress, setLastAddress] = useState(address)
  if (address !== undefined && address !== lastAddress) setLastAddress(address)
  const shownAddress = address ?? lastAddress
  // Once opened, the panel stays mounted (hidden while closed), so its sections keep the data they read.
  const [opened, setOpened] = useState(false)
  if (motion.present && !opened) setOpened(true)
  const [completedOnboarding, setCompletedOnboarding] = useState<ReadonlySet<string>>(() => new Set())
  const [showRecovery, setShowRecovery] = useState(false)
  // A dismissed toast stays hidden for the rest of that outage; the next
  // healthy connection clears the dismissal.
  const [connectionDismissed, setConnectionDismissed] = useState(false)
  const openSection = useCallback((id: string) => { show(id) }, [show])

  // The ledger tick keeps the nav rows fresh: registrants re-register with
  // freshly localized text on locale change, and the trigger/header/close
  // seats re-render through their own outlets' subscriptions.
  const rows = useSections(s => s)
  const connectionState = useConnectionState(state => state)
  const previousConnectionState = useRef(connectionState)
  const onboardingSteps = useOnboardingSteps(s => s)
  const onboardingActive = useSessions(state =>
    state.phase === 'ready'
    && (state.current === undefined || state.byId[state.current]?.blank === true))
  const onboardingStep = onboardingActive
    ? onboardingSteps.find(step => !completedOnboarding.has(step.id))
    : undefined

  useEffect(() => {
    if (onboardingActive) return
    setCompletedOnboarding(new Set())
  }, [onboardingActive])

  // Whether the current outage outlasted the grace on a visible page.
  const [graceElapsed, setGraceElapsed] = useState(false)
  // Whether the toast has said "disconnected" during the current outage. The retry loop alternates between
  // disconnected (backoff wait) and connecting (attempt); the connecting and recovered toasts only follow a shown
  // disconnected toast, so an outage always opens with "disconnected".
  const [disconnectedShown, setDisconnectedShown] = useState(false)
  const pageVisible = usePageVisible()
  useEffect(() => {
    if (connectionState === 'connected' || !pageVisible) return
    const timeout = window.setTimeout(() => { setGraceElapsed(true) }, OUTAGE_GRACE_MS)
    return () => { window.clearTimeout(timeout) }
  }, [connectionState, pageVisible])
  useEffect(() => {
    if (graceElapsed && connectionState === 'disconnected' && !connectionDismissed) setDisconnectedShown(true)
  }, [graceElapsed, connectionState, connectionDismissed])

  useLayoutEffect(() => {
    const previous = previousConnectionState.current
    previousConnectionState.current = connectionState
    if (connectionState !== 'connected') {
      setShowRecovery(false)
      return
    }
    setConnectionDismissed(false)
    setGraceElapsed(false)
    setDisconnectedShown(false)
    if ((previous !== 'disconnected' && previous !== 'connecting') || !disconnectedShown) return
    setShowRecovery(true)
    const timeout = window.setTimeout(() => { setShowRecovery(false) }, RECOVERY_CONFIRMATION_MS)
    return () => { window.clearTimeout(timeout) }
  }, [connectionState])

  const completeOnboardingStep = useCallback((id: string) => {
    setCompletedOnboarding((previous) => {
      if (previous.has(id)) return previous
      return new Set([...previous, id])
    })
  }, [])

  const dismissConnection = () => {
    if (connectionState === 'connected') setShowRecovery(false)
    else setConnectionDismissed(true)
  }

  let connectionIndicator: ConnectionIndicatorState | undefined
  if (connectionDismissed || (connectionState !== 'connected' && !graceElapsed)) {
    connectionIndicator = undefined
  } else if (connectionState === 'disconnected') {
    connectionIndicator = 'disconnected'
  } else if (connectionState === 'connecting') {
    if (disconnectedShown) connectionIndicator = 'connecting'
    connectionIndicator = 'connecting'
  } else if (showRecovery) {
    connectionIndicator = 'recovered'
  }

  return (
    <>
      <div className={clsx(css.triggerRow, !wide && css.railRow)} />
      <ConnectionIndicator
        state={connectionIndicator}
        disconnectedLabel={t('connection.error')}
        connectingLabel={t('connection.connecting')}
        recoveredLabel={t('connection.connected')}
        reconnectActionLabel={t('connection.reconnect')}
        dismissLabel={t('close')}
        onReconnect={reconnect}
        onDismiss={dismissConnection}
      />
      {(motion.present || opened) && shownAddress !== undefined && (
        <SettingsPanel
          shown={motion.present}
          rows={rows}
          renderSlot={renderSlot}
          activeId={shownAddress.section}
          detail={shownAddress.detail}
          onSelect={show}
          onClose={close}
          t={t}
          motion={motion}
          panelRef={panelRef}
        />
      )}
      {/* Dialog chrome and `#root` inert ownership live inside each step's
          visible branch. A step still deciding (private facts loading)
          renders null, so nothing paints or blocks while it decides. */}
      {onboardingStep !== undefined && renderSlot('settings.onboarding', {
        stepId: onboardingStep.id,
        complete: () => { completeOnboardingStep(onboardingStep.id) },
        openSection,
      }, { only: onboardingStep.id })}
    </>
  )
}

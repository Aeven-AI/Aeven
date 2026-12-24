/**
 * Workspace browser tree row components (figma Cell set 14:3080): pure presentational —
 * all data and callbacks arrive via props. Hover swaps (time->ellipsis, action
 * buttons) are CSS-only. Row ... menus are visual-only except workspace
 * Rename/Delete and session Rename/Fork/Archive; the session hover card is
 * suppressed while its menu is open, and a session row whose title is still
 * being created offers no Rename.
 *
 * A Workspace row's leading glyph has exactly two states — the open folder
 * while the group is expanded, the closed folder while it is folded — and the
 * row's own click owns the toggle.
 */
import { memo, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import clsx from 'clsx'
import {
  IconAlarmClockOutline16, IconBranchOutline16,
  IconChatPlusAnimated,
  IconEditOutline16, IconLucideCircleAlert, IconLucideClock, IconLucideDownload, IconLucidePause,
  IconLucideCircle, IconLucideCircleArrow, IconLucideCircleArrowRight, IconLucideUsers, IconLucideCircleEllipsis,
  IconLucideMessageCircleQuestionMark,
  IconLucideCopy, IconLucideFolder, IconLucideFolderOpen,
  IconTrashOutline16, Menu,
  Spinner, StateDot, Tooltip, useLeaveAnimation,
} from '@aeven/client-ui-primitives'
import type { MenuEntry, StateDotState } from '@aeven/client-ui-primitives'
import { shallowEqual } from '@aeven/client-store'
import type { ReactNode } from 'react'
import type { WorkspaceFilesView } from '@aeven/api-workspace-controller/client'
import type { SessionId } from '@aeven/session/types'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import { sessionPathOf } from '../session-url.ts'
import type { GroupNode, SearchResultNode, SessionNode } from '../tree.ts'
import css from './Rows.module.css'

/** The standard locale seat, prop-passed from the browser root. */
type RowTranslate = WorkspaceBrowserProps['t']

/**
 * Modifier keys whose meaning is "open this link somewhere else": a new window,
 * a new tab, or a download the browser owns. Holding one must reach the browser
 * untouched, exactly as it does on the sidebar's New Session link.
 */
const NAVIGATION_MODIFIER_KEYS = ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const

/**
 * Whether an activation is the browser's own navigation, and so ours to handle.
 *
 * Only an unmodified primary pointer click is. Middle click, the context menu's
 * "Open link in new window", and Cmd/Ctrl/Shift/Alt-click each mean "somewhere
 * else", and swallowing them would leave a link that behaves like a button.
 * @param event - the React activation event on a row's link.
 * @returns true when the row should open the Session in place instead.
 */
export function isPlainActivation(event: ReactMouseEvent): boolean {
  // A real primary click reports 0, and so does the click a link synthesizes
  // for Enter, which is the keyboard's own navigation and takes this path too.
  if (event.button !== 0) return false
  return !NAVIGATION_MODIFIER_KEYS.some(key => event[key])
}

/**
 * A Workspace's file status as the line at the bottom of its row menu, or none
 * while the menu offers to install Git instead.
 */
function filesStatusEntry(files: WorkspaceFilesView, t: RowTranslate): MenuEntry | undefined {
  const line = (text: string, icon: ReactNode, trailing?: string): MenuEntry => ({
    type: 'status', id: 'files', text, icon, ...trailing === undefined ? {} : { trailing },
  })
  switch (files.state) {
    case 'syncing': return line(
      t('files.syncing'),
      <Spinner />,
      files.progress === null ? undefined : `${String(Math.floor(files.progress * 100))}%`,
    )
    case 'installing': return line(t('files.installing'), <Spinner />)
    case 'preparing': return line(t('files.preparing'), <Spinner />)
    case 'paused': return line(t('files.paused'), <IconLucidePause />)
    case 'stopped': return line(t('files.stopped'), <IconLucidePause />)
    case 'waiting': return line(t('files.waiting'), <IconLucideClock />)
    case 'git-needed': return undefined
    case 'conflict': return line(
      t(files.count === 1 ? 'files.conflict.one' : 'files.conflict.other', { n: files.count ?? 0 }),
      <IconLucideCircleAlert />,
    )
    case 'failed': return line(failureText(files.reason, files.count, t), <IconLucideCircleAlert />)
    /* v8 ignore next -- closed WorkspaceFileState union */
    default: return assertNever(files.state)
  }
}

/**
 * A Workspace's file status as its short label, such as the caption of its bar in Settings → Sync → Files.
 * @param files - the status.
 * @param t - the workspace namespace's translate.
 * @returns the label without the percentage.
 */
export function filesStatusLabel(files: WorkspaceFilesView, t: RowTranslate): string {
  const entry = filesStatusEntry(files, t)
  return entry === undefined || !('type' in entry) || entry.type !== 'status' ? t('files.gitNeeded') : entry.text
}

/** The short reason a Workspace's files cannot arrive. */
function failureText(reason: WorkspaceFilesView['reason'], count: number | null, t: RowTranslate): string {
  switch (reason) {
    case 'access': return t('files.failed.access')
    case 'network': return t('files.failed.network')
    case 'disk': return t('files.failed.disk')
    case 'folder': return t('files.failed.folder')
    case 'git-install': return t('files.failed.gitInstall')
    case 'unstorable': return t(count === 1 ? 'files.failed.unstorable.one' : 'files.failed.unstorable.other', { n: count ?? 0 })
    case 'unknown':
    case null: return t('files.failed.unknown')
    /* v8 ignore next -- closed WorkspaceFileFailure union */
    default: return assertNever(reason)
  }
}

/** Whether a Workspace's repository waits for Git, so its menu offers to install it. */
function needsGit(files: WorkspaceFilesView | null): boolean {
  return files?.state === 'git-needed' || (files?.state === 'failed' && files.reason === 'git-install')
}

/**
 * Row display title: a Session with no durable title — the provisional New
 * Session row, and the just-started row whose title the Host has not projected
 * yet — shows the localized New Session label rather than the fallback the data
 * layer resolves (its id). The label the reader saw when the row appeared is
 * the one it keeps until a real title arrives.
 */
function displayTitle(node: SessionNode, t: RowTranslate): string {
  return node.blank || node.untitled ? t('session.new') : node.title
}

/**
 * Row drag wiring supplied by the tree owner. `drop` reports the half of the
 * row where the pointer released so the owner can resolve an insert anchor.
 * A row keeps the functions of its last draw, so they read the owner's current
 * drag state when called.
 */
export interface RowDragProps {
  /** Start dragging this row. */
  start: () => void
  /** A compatible row drag is in flight. */
  active: boolean
  /** Current marker on this row: insert line above, below, or none. */
  marker: 'before' | 'after' | null
  /** Report the hovered half while a compatible drag passes over this row. */
  hover: (half: 'before' | 'after') => void
  drop: (half: 'before' | 'after') => void
  end: () => void
}

/** Drag lifecycle owned by a workspace row; its enclosing group owns hit testing. */
interface WorkspaceRowDragProps {
  start: () => void
  end: () => void
}

/** Pointer-position half of a row (insert line above or below). */
function rowHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/**
 * Header row label: a Workspace group reads that Workspace's title, while every
 * derived bucket reads dictionary copy named by its discriminant.
 * @param group - derived group node.
 * @param t - the browser root's locale seat.
 * @returns the row's visible label.
 */
function groupLabel(group: GroupNode, t: RowTranslate): string {
  switch (group.bucket) {
    case 'ungrouped': return t('group.ungrouped')
    case 'archived': return t('group.archived')
    case 'trash': return t('group.trash')
    case 'needs-input': return t('status.group.needsInput')
    case 'working': return t('status.group.working')
    case 'completed': return t('status.group.completed')
    case undefined: return group.label
    /* v8 ignore next -- closed GroupBucket union */
    default: return assertNever(group.bucket)
  }
}

/** What a Workspace row shows, and what its controls do. */
interface ProjectRowProps {
  group: GroupNode
  onToggle: () => void
  /** Mint the address for a browser-owned open of this row's New Session link. */
  newSessionHref: () => { href: string; sessionId: SessionId }
  /** Start a New Session in this row's Workspace. */
  onCreate: () => void
  /** Real-Workspace actions; absent for the ungrouped bucket (no menu shown). */
  actions?: {
    rename: () => void
    delete: () => void
    bind?: (() => void) | undefined
    sendCopy?: (() => void) | undefined
    transfer?: (() => void) | undefined
    together?: (() => void) | undefined
    installGit?: (() => void) | undefined
    compare?: (() => void) | undefined
  } | undefined
  /** The row's own menu, in place of the Workspace actions: the Trash section and a Workspace in it use one. */
  menu?: { readonly items: readonly MenuEntry[]; readonly onSelect: (id: string) => void } | undefined
  /** Present only for real Workspace rows in the grouped view. */
  drag?: WorkspaceRowDragProps | undefined
  t: RowTranslate
}

/**
 * Project (workspace) header row: folder + title, where the folder itself is
 * the fold state (open while the group is expanded, closed while it is
 * folded); row hover reveals the options and create controls, and dwelling on a real
 * Workspace shows its hover card (the ungrouped bucket has none).
 * `containsCurrent` arrives on the node (derivation fact, no renderer scan).
 * @param props.group - derived group node.
 * @param props.onToggle - expand/collapse the group.
 * @param props.newSessionHref - mint the address the row's New Session link names.
 * @param props.onCreate - start a New Session in this row's Workspace.
 * @param props.actions - real-Workspace actions; absent for the ungrouped bucket.
 * @param props.menu - the row's own menu, in place of the Workspace actions, for a Trash row.
 * @param props.drag - optional workspace-row drag wiring.
 * @param props.t - the browser root's locale seat.
 * @returns the row element.
 */
export function ProjectRowItem(props: ProjectRowProps) {
  // The functions are new with every list change, which rarely changes what the row shows: they are called through here.
  const latest = useRef(props)
  latest.current = props
  return <ProjectRow {...props} latest={latest} />
}

/** The Workspace actions a row's menu offers where they are given. */
const OPTIONAL_ACTIONS = ['bind', 'sendCopy', 'transfer', 'together', 'installGit', 'compare'] as const

const ProjectRow = memo(function ProjectRow({ group, actions, menu, drag, t, latest }: ProjectRowProps & {
  /** The newest props, whose functions may be newer than those of the last draw. */
  latest: { readonly current: ProjectRowProps }
}) {
  const row = group
  const label = groupLabel(row, t)
  // A disk that cannot take the files is the device's matter, shown in Settings → Sync → Files rather than on every
  // Workspace it holds back.
  const filesEntry = row.files === null || (row.files.state === 'failed' && row.files.reason === 'disk')
    ? undefined
    : filesStatusEntry(row.files, t)
  const [menuOpen, setMenuOpen] = useState(false)
  /**
   * The chat a browser-owned open of this row's New Session link starts.
   *
   * Asked once and held in state, not re-asked every render: the address has to
   * hold still while the reader looks at it, or it could not be copied or
   * opened deliberately. A plain press runs the New Session flow instead — see
   * the link's own comment — so this is what middle click, the context menu and
   * a copied address produce, not what a plain press opens.
   *
   * The ungrouped bucket accounts for Sessions no Workspace owns, so it has no
   * Workspace to name and mints no chat: its row carries no create control
   * rather than one that would start a chat somewhere else.
   */
  const [newSession, setNewSession] = useState(() => (
    row.workspaceId === undefined || row.managed ? undefined : latest.current.newSessionHref().href
  ))
  // Delete workspace moves it to the Trash with its sessions, from where it can
  // be restored, so the row reads like the others rather than as destructive.
  // Choosing the workspace's folder is the same action whether the workspace
  // arrived from another device without one or its directory moved since, so
  // the row offers it in both cases.
  // Syncing is never the first thing the menu offers: the files' status and the
  // Git install sit below the Workspace actions.
  // Handing the Workspace to someone else forms its own group between Rename and the folder actions.
  const shareItems: MenuEntry[] = [
    ...actions?.transfer === undefined ? [] : [{ id: 'transfer', label: t('transfer'), icon: <IconLucideCircleArrowRight /> }],
    ...actions?.sendCopy === undefined ? [] : [{ id: 'send-copy', label: t('sendCopy'), icon: <IconLucideCopy /> }],
    ...actions?.together === undefined ? [] : [{ id: 'together', label: t('together'), icon: <IconLucideUsers /> }],
  ]
  const workspaceMenuItems: MenuEntry[] = [
    { id: 'rename', label: t('rename'), icon: <IconEditOutline16 /> },
    ...shareItems.length === 0 ? [] : [{ type: 'separator' as const, id: 'share-separator', blank: true }, ...shareItems, { type: 'separator' as const, id: 'folder-separator', blank: true }],
    ...actions?.bind === undefined ? [] : [{ id: 'bind', label: t('bind.workspace'), icon: <IconLucideFolder /> }],
    { id: 'delete', label: t('delete.workspace'), icon: <IconTrashOutline16 /> },
    ...filesEntry === undefined && !needsGit(row.files) ? [] : [{ type: 'separator' as const, id: 'files-separator', blank: true }],
    ...filesEntry === undefined ? [] : [filesEntry],
    ...needsGit(row.files) ? [{ id: 'install-git', label: t('files.installGit'), icon: <IconLucideDownload /> }] : [],
    ...row.files?.state === 'conflict' ? [{ id: 'compare', label: t('files.compare'), icon: <IconBranchOutline16 /> }] : [],
  ]
  return (
    <div
      className={clsx(css.projectRow, menuOpen && css.menuOpen)}
      role="treeitem"
      aria-expanded={row.expanded}
      onClick={() => { latest.current.onToggle() }}
      draggable={drag !== undefined}
      onDragStart={drag === undefined
        ? undefined
        : (e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', row.key)
          latest.current.drag?.start()
        }}
      onDragEnd={drag === undefined ? undefined : () => { latest.current.drag?.end() }}
    >
      <span className={clsx(css.slot, css.folder)}>
        {row.expanded ? <IconLucideFolderOpen /> : <IconLucideFolder />}
      </span>
      <span className={css.projectText}>
        <span className={css.title}>{label}</span>
      </span>
      <span className={css.rowActions}>
        {(actions !== undefined || menu !== undefined) && (
          <Menu
            open={menuOpen}
            onClose={() => { setMenuOpen(false) }}
            items={menu?.items ?? workspaceMenuItems}
            onSelect={(id) => {
              setMenuOpen(false)
              const { actions, menu } = latest.current
              if (menu !== undefined) {
                menu.onSelect(id)
                return
              }
              if (actions === undefined) return
              // Unknown ids leave before the dispatch: a future menu row must
              // not inherit the destructive branch as an else fallback.
              if (id === 'bind') {
                actions.bind?.()
                return
              }
              if (id === 'send-copy') {
                actions.sendCopy?.()
                return
              }
              if (id === 'transfer') {
                actions.transfer?.()
                return
              }
              if (id === 'together') {
                actions.together?.()
                return
              }
              if (id === 'install-git') {
                actions.installGit?.()
                return
              }
              if (id === 'compare') {
                actions.compare?.()
                return
              }
              /* v8 ignore next -- Menu emits only the rows supplied above. */
              if (id !== 'rename' && id !== 'delete') return
              if (id === 'rename') actions.rename()
              else actions.delete()
            }}
            portal
            closeOnPointerLeave
            anchor={(
              <Tooltip label={t('actions.workspace.tooltip')} side="top" anchor="icon">
                <button
                  type="button"
                  className={clsx(css.iconButton, css.fullHeightAction)}
                  aria-label={t('actions.workspace.aria', { name: label })}
                  onClick={(e) => { e.stopPropagation(); setMenuOpen(v => !v) }}
                >
                  <IconLucideCircleEllipsis className={css.actionIcon} />
                </button>
              </Tooltip>
            )}
          />
        )}
        {newSession !== undefined && (
          <Tooltip label={t('actions.newSession.tooltip')} side="top" anchor="icon">
            {/* A real anchor, not a button with a click handler: the browser
                then owns middle-click, "Open link in new window" and the
                status-bar address, which no scripted `window.open` gives back.
                A plain press runs the New Session flow, which reuses the
                Workspace's never-prompted chat before it creates one — text
                left unsent there comes back with it. `draggable` is off so a
                press here starts the row's own reorder drag rather than the
                browser's link drag. */}
            <a
              className={clsx(css.iconButton, css.trailingAction)}
              href={newSession}
              draggable={false}
              aria-label={t('actions.newSession.aria', { name: label })}
              onClick={(event) => {
                // The row's own click owns the fold toggle, so this control
                // stays separate from it whatever the activation means.
                event.stopPropagation()
                if (!isPlainActivation(event)) return
                // A plain press is ours: the SPA starts the chat, and cancelling
                // the default action is what keeps the browser from following
                // the href out of the page. Every other activation is left to
                // the browser, which owns the window it can open this address
                // in.
                event.preventDefault()
                latest.current.onCreate()
                setNewSession(latest.current.newSessionHref().href)
              }}
            >
              {/* The New Session mark itself, so the row's add affordance and the
                  Chat row above it read as the same action. */}
              <IconChatPlusAnimated className={css.actionIcon} />
            </a>
          </Tooltip>
        )}
      </span>
    </div>
  )
}, (before, after) =>
  shallowEqual({ ...before.group, sessions: undefined }, { ...after.group, sessions: undefined })
  && (before.actions === undefined) === (after.actions === undefined)
  && OPTIONAL_ACTIONS.every(name => (before.actions?.[name] === undefined) === (after.actions?.[name] === undefined))
  && before.menu === after.menu
  && (before.drag === undefined) === (after.drag === undefined)
  && before.t === after.t)

/* v8 ignore next 3 -- closed-union backstop; only reached if a value is forged */
function assertNever(value: never): never {
  throw new Error(`unknown variant: ${String(value)}`)
}

/** A row's status mark: one of the dot states, or the pending-interaction mark
 * every pending kind shares — one glyph whose label carries the kind. */
type SessionMarkState = StateDotState | 'pending'

interface SessionStatus {
  state: SessionMarkState
  label: string
  /** A finished Session the reader has not opened since; its ring draws at full strength. */
  unread?: boolean
}

/**
 * Session status presentation; pending interaction is primary and live activity
 * outranks completion reminders. A Session's own Agent, its running subagents,
 * and its live background jobs are all work in flight, so each one that applies
 * contributes a status beside the primary.
 */
function sessionStatuses(
  node: Pick<SessionNode,
    'pendingInteraction' | 'running' | 'runningSubagentCount' | 'runningJobCount' | 'completed'>,
  t: RowTranslate,
): readonly [SessionStatus, ...SessionStatus[]] {
  const subagents: SessionStatus | undefined = node.runningSubagentCount === 0
    ? undefined
    : {
      state: 'ongoing',
      label: t(
        node.runningSubagentCount === 1
          ? 'status.subagentsRunning.one'
          : 'status.subagentsRunning.other',
        { n: node.runningSubagentCount },
      ),
    }
  // A job keeps working between turns, so its status is what tells a reader
  // that an idle-looking Session is not finished.
  const jobs: SessionStatus | undefined = node.runningJobCount === 0
    ? undefined
    : {
      state: 'ongoing',
      label: t(
        node.runningJobCount === 1
          ? 'status.jobsRunning.one'
          : 'status.jobsRunning.other',
        { n: node.runningJobCount },
      ),
    }
  let pending: SessionStatus | undefined
  switch (node.pendingInteraction) {
    case 'approval':
      pending = { state: 'pending', label: t('status.waitingApproval') }
      break
    case 'plan-review':
      pending = { state: 'pending', label: t('status.planReview') }
      break
    case 'question':
      pending = { state: 'pending', label: t('status.waitingAnswer') }
      break
    case undefined: break
    /* v8 ignore next -- closed PendingInteractionStatus union */
    default: return assertNever(node.pendingInteraction)
  }
  if (pending !== undefined) return withLiveWork(pending, subagents, jobs)
  if (node.running) return withLiveWork({ state: 'ongoing', label: t('status.running') }, subagents, jobs)
  if (subagents !== undefined) return withLiveWork(subagents, jobs)
  if (jobs !== undefined) return [jobs]
  if (node.completed) return [{ state: 'done', label: t('status.completed'), unread: true }]
  return [{ state: 'done', label: t('status.idle') }]
}

/** One primary status followed by every live-work status that also applies. */
function withLiveWork(
  primary: SessionStatus,
  ...extras: readonly (SessionStatus | undefined)[]
): readonly [SessionStatus, ...SessionStatus[]] {
  return [primary, ...extras.filter((extra): extra is SessionStatus => extra !== undefined)]
}

/** The arrow in the ring of the selected Session. The ring stays and brightens; the arrow fades in and out over it. */
function SelectedArrow({ selected }: { selected: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const { present, props } = useLeaveAnimation(selected, ref)
  if (!present) return null
  return <span ref={ref} className={css.selectedArrow} {...props}><IconLucideCircleArrow /></span>
}

/**
 * The status mark itself: work in flight is the shared Aeven loading glyph —
 * one 18px #000000 mark rotating — rather than a state dot, so a running
 * Session reads the same in the list as every other in-flight surface; a
 * Session at rest carries an empty ring, or the ring with an arrow when it is
 * the selected Session, at low opacity until the pointer is on the row or the
 * row is the selected Session; an unread Session's ring stays at full strength.
 * A search result at rest turns its ring into the arrow ring while the pointer
 * is on it.
 */
function StatusMark({ state, unread, selected, hoverArrow }: {
  state: SessionMarkState
  unread: boolean
  selected: boolean
  hoverArrow: boolean
}) {
  if (state === 'ongoing') return <Spinner className={css.runningMark} />
  if (state === 'done') {
    if (!hoverArrow) {
      return (
        <>
          <IconLucideCircle className={clsx(css.idleMark, unread && css.unread)} />
          <SelectedArrow selected={selected} />
        </>
      )
    }
    return (
      <>
        <IconLucideCircle className={clsx(css.idleMark, unread && css.unread, css.restRing)} />
        <IconLucideCircleArrowRight className={clsx(css.idleMark, css.hoverArrow)} />
      </>
    )
  }
  if (state === 'pending') return <IconLucideMessageCircleQuestionMark className={css.pendingMark} />
  return <StateDot state={state} />
}

/**
 * Primary status mark plus every status's screen-reader label, shared by the search and session rows.
 * @param props.statuses - the primary status first, then every live-work status that also applies.
 * @param props.selected - whether the row is the selected Session, which marks it at rest with the arrow ring.
 * @param props.hoverArrow - whether the ring at rest turns into the arrow ring under the pointer (search results).
 * @returns the mark and its hidden labels.
 */
function SessionStatusDots({ statuses, selected = false, hoverArrow = false }: {
  statuses: readonly [SessionStatus, ...SessionStatus[]]
  selected?: boolean
  hoverArrow?: boolean
}) {
  return (
    <>
      <StatusMark state={statuses[0].state} unread={statuses[0].unread === true} selected={selected} hoverArrow={hoverArrow} />
      {statuses.map(status => (
        <span className={css.visuallyHidden} key={status.label}>{status.label}</span>
      ))}
    </>
  )
}

/** Non-interactive active-Schedule marker; the enclosing row remains the only action. */
function ActiveScheduleIndicator({ t, search = false }: { t: RowTranslate; search?: boolean }) {
  const label = t('schedule.active')
  return (
    <span
      className={clsx(css.scheduleIndicator, search && css.searchScheduleIndicator)}
      role="img"
      aria-label={label}
      title={label}
    >
      <IconAlarmClockOutline16 />
    </span>
  )
}

/**
 * One flat search result: title, Workspace context, and optional content
 * excerpt. Content matches retain their exact durable event destination.
 *
 * The title follows the Session row's rule: a Session with no durable title
 * reads as the New Session label rather than the identity fallback the data
 * layer resolves, so a content match inside a chat the reader just started is
 * named the way the navigation names it.
 * @param props.result - merged local/content search row.
 * @param props.currentId - selected session id.
 * @param props.onOpen - open the selected session.
 * @param props.t - Workspace-browser translation seat.
 * @returns the result button.
 */
export function SearchResultItem({ result, currentId, onOpen, t }: {
  result: SearchResultNode
  currentId: string | undefined
  onOpen: (id: SearchResultNode['id'], matchSeq?: SearchResultNode['matchSeq']) => void
  t: RowTranslate
}) {
  const selected = result.id === currentId
  const statuses = sessionStatuses(result, t)
  return (
    <button
      type="button"
      className={clsx(css.searchResultRow, selected && css.selected)}
      role="treeitem"
      aria-selected={selected}
      onClick={() => { onOpen(result.id, result.matchSeq) }}
    >
      <span className={css.searchResultHeading}>
        <span className={css.slot}>
          <SessionStatusDots statuses={statuses} hoverArrow />
        </span>
        <span className={css.searchResultTitle}>
          {result.untitled ? t('session.new') : result.title}
        </span>
        {result.hasActiveSchedule && <ActiveScheduleIndicator t={t} search />}
      </span>
      <span className={css.searchResultMeta}>
        <span className={css.searchResultWorkspace}>{result.workspace || t('group.ungrouped')}</span>
        {result.snippet !== undefined && (
          <span className={css.searchResultSnippet}>{result.snippet}</span>
        )}
      </span>
    </button>
  )
}

/**
 * One top-level 34px session row: status dot (pending user interaction outranks
 * own or descendant activity) and title. The Session's actions live in the
 * conversation's options menu, not on the row. The row's content is an anchor
 * on the Session's `/c/<id>` address, so the browser can open the chat in a new
 * window; the row keeps the hit area around it.
 * @param props.node - derived session node.
 * @param props.currentId - selected session id (row highlight).
 * @param props.onOpen - open a session by id (a plain click on the row).
 * @param props.onReveal - scroll this row into view after search navigation, then acknowledge it.
 * @param props.drag - optional draggable-row wiring.
 * @param props.t - the browser root's locale seat.
 * @returns the session row.
 */
export const SessionNodeItem = memo(function SessionNodeItem({
  node, currentId, onOpen, onReveal, drag, t,
}: {
  node: SessionNode
  currentId: string | undefined
  onOpen: (id: SessionNode['id']) => void
  /** Scroll this row into view after search navigation, then acknowledge it. */
  onReveal?: (() => void) | undefined
  /** Present only on draggable rows (workspace-group sessions outside search). */
  drag?: RowDragProps | undefined
  t: RowTranslate
}) {
  const row = node
  const title = displayTitle(node, t)
  const selected = node.id === currentId
  const statuses = sessionStatuses(node, t)
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (onReveal === undefined) return
    rowRef.current?.scrollIntoView({ block: 'nearest' })
    onReveal()
  }, [onReveal])
  // Figma session cell: pad 8, status slot 16, then a 4px title gap.
  const ownRow = (
    <div
      ref={rowRef}
      className={clsx(
        css.sessionRow, selected && css.selected,
        drag?.marker === 'before' && css.dropBefore, drag?.marker === 'after' && css.dropAfter,
      )}
      role="treeitem"
      aria-selected={selected}
      onClick={(event) => {
        if (!isPlainActivation(event)) return
        // A plain click is ours: the SPA opens the Session and pushes history,
        // and cancelling the default action is what keeps the browser from
        // following the href out of the page. Every other activation is left
        // to the browser, which owns the new window this link can be opened in.
        event.preventDefault()
        onOpen(node.id)
      }}
      draggable={drag !== undefined}
      onDragStart={drag === undefined
        ? undefined
        : (e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', node.id)
          drag.start()
        }}
      onDragEnd={drag?.end}
      onDragOver={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          drag.hover(rowHalf(e))
        }}
      onDrop={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          drag.drop(rowHalf(e))
        }}
    >
      {/* A real anchor, not a click handler on a row: the browser then owns
          middle-click, "Open link in new window" and the status-bar address,
          which no scripted `window.open` gives back. The row's own handler
          above still opens a plain click in place. `draggable` is off so a
          press here starts the row's own reorder drag rather than the
          browser's link drag. */}
      <a
        className={css.sessionLink}
        href={sessionPathOf(node.id)}
        draggable={false}
      >
        {/* Pending interaction and own or descendant activity outrank the
            finished-but-unviewed reminder, which returns after activity stops
            and is cleared by opening the session. */}
        <span className={css.slot}>
          <SessionStatusDots statuses={statuses} selected={selected} />
        </span>
        <span className={css.title}>{title}</span>
        {row.hasActiveSchedule && <ActiveScheduleIndicator t={t} />}
      </a>
    </div>
  )
  return ownRow
}, (before, after) =>
  // Every list change derives new nodes for all rows, of which there can be
  // hundreds; only the ones that show something else draw again.
  shallowEqual(before.node, after.node)
  && (before.node.id === before.currentId) === (after.node.id === after.currentId)
  && before.onOpen === after.onOpen
  && before.onReveal === after.onReveal
  && (before.drag === undefined) === (after.drag === undefined)
  && before.drag?.active === after.drag?.active
  && before.drag?.marker === after.drag?.marker
  && before.t === after.t)

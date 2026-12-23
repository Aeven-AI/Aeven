/**
 * The workspace/session browsing region filling the sidebar shell's
 * `sidebar.workspaces` hole: the Workspace tree, the status buckets, and the
 * workspace dialogs. The region's controls (view options, add workspace) are the header
 * cluster's, and the view preferences they write arrive through the shared
 * viewing store; search runs in the header's own popup (SearchDialog.tsx).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, DiffBlock, hostFetch, IconLucideFolder, IconLucideListChevronsDownUp, IconLucideListChevronsUpDown,
  IconLucideRotateCcw, IconTrashOutline16, Modal, SettingsSelect, Spinner, useLeaveAnimation,
} from '@aeven/client-ui-primitives'
import type { SessionListState } from '@aeven/api-session-controller/client'
import type {
  WorkspaceConflictView, WorkspaceId, WorkspaceTrashedSession, WorkspaceView,
} from '@aeven/api-workspace-controller/client'
import type { SessionId } from '@aeven/session/types'
import type { SendCopyOutcome, TogetherFailure, TogetherProject, TogetherTarget, WorkspaceBrowserProps } from '../contract/slots.ts'
import type { SessionOrderAccountSync } from '../stores.ts'
import type { SessionMoveTarget } from '../navigation.ts'
import type { GroupNode, SessionNode, SessionOrderBy } from '../tree.ts'
import {
  ARCHIVED_KEY, deriveArchived, deriveGroups, deriveStatusBuckets, managedFirst, managedSessionIds, orderGroupsByRecency,
  owningGroupKey, STATUS_BUCKET_KEYS, TRASH_KEY, trashHiddenSessionIds, UNGROUPED_KEY,
} from '../tree.ts'
import { isPlainActivation, ProjectRowItem, SessionNodeItem } from './Rows.tsx'
import { ChatChecklist, pickChats, type ChecklistChat } from './ChatChecklist.tsx'
import { TogetherDialog } from './TogetherDialog.tsx'
import css from './WorkspaceBrowser.module.css'

/** Session rows visible per Workspace before the local overflow control. */
const COLLAPSED_SESSION_LIMIT = 5

/** What the offer dialog sends: a copy of a Workspace, or the Workspace itself. */
type OfferKind = 'copy' | 'transfer'

/** The offer dialog's lines for each kind of offer. */
const OFFER_KEYS = {
  copy: { title: 'sendCopy.title', desc: 'sendCopy.desc', send: 'sendCopy.send' },
  transfer: { title: 'transfer.title', desc: 'transfer.desc', send: 'transfer.send' },
} as const satisfies Record<OfferKind, { title: string; desc: string; send: string }>

/** The message the offer dialog's failure modal shows for each way an offer was not sent. */
const SEND_FAILURE_KEYS = {
  copy: {
    'invalid-email': 'sendCopy.invalidEmail',
    'too-large': 'sendCopy.tooLarge',
    'limit': 'sendCopy.limit',
    'locked': 'sendCopy.locked',
    'failed': 'sendCopy.failed',
  },
  transfer: {
    'invalid-email': 'sendCopy.invalidEmail',
    'too-large': 'sendCopy.tooLarge',
    'limit': 'transfer.limit',
    'locked': 'sendCopy.locked',
    'failed': 'transfer.failed',
  },
} as const satisfies Record<OfferKind, Record<Exclude<SendCopyOutcome, 'sent'>, string>>

/** The message the Transfer dialog of a shared Workspace shows for each way the transfer was not sent. */
const HAND_OVER_FAILURE_KEYS = {
  'invalid-email': 'transfer.failed',
  'already-member': 'transfer.failed',
  'not-allowed': 'together.notAllowed',
  'limit': 'transfer.limit',
  'locked': 'sendCopy.locked',
  'busy': 'transfer.failed',
  'failed': 'transfer.failed',
} as const satisfies Record<TogetherFailure, string>

/**
 * The key a Work together target's project is remembered under.
 * @param target - the Workspace or the chat.
 * @returns the key.
 */
function togetherKey(target: TogetherTarget): string {
  return target.kind === 'workspace' ? `workspace:${target.workspaceId}` : `chat:${target.sessionId}`
}

/** Fold one Workspace without charging its provisional New Session against the ordinary-row limit. */
function collapsedSessionRows(sessions: readonly SessionNode[]): {
  rows: readonly SessionNode[]
  hiddenCount: number
} {
  let ordinaryCount = 0
  const rows = sessions.filter((session) => {
    if (session.blank) return true
    if (ordinaryCount >= COLLAPSED_SESSION_LIMIT) return false
    ordinaryCount += 1
    return true
  })
  return { rows, hiddenCount: sessions.length - rows.length }
}

/** Immutable membership toggle for the local expand-all array. */
function toggled(list: readonly string[], key: string): string[] {
  return list.includes(key) ? list.filter(k => k !== key) : [...list, key]
}

/**
 * Accept the native drag at document level while a row drag is active: row
 * hover still owns the insertion marker, and releasing outside the list must
 * not be rendered as a rejected drop before dragend commits that last marker.
 */
function useNativeDragAcceptance(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const acceptDrag = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const acceptDrop = (event: DragEvent): void => { event.preventDefault() }
    document.addEventListener('dragover', acceptDrag)
    document.addEventListener('drop', acceptDrop)
    return () => {
      document.removeEventListener('dragover', acceptDrag)
      document.removeEventListener('drop', acceptDrop)
    }
  }, [active])
}

/**
 * Lift blank Sessions to the head of an order, keeping the rest in place. New Session reuses a Workspace's
 * blank Session wherever its slot sits, and a New Session row always leads its Workspace.
 */
function blankFirst(order: readonly SessionId[], byId: SessionListState['byId']): SessionId[] {
  const blank = order.filter(id => byId[id]?.blank === true)
  return blank.length === 0 ? [...order] : [...blank, ...order.filter(id => byId[id]?.blank !== true)]
}

/** Reconcile a stored view order with the Workspace's current session account; blank Sessions lead. */
function reconciledSessionOrder(
  sessionIds: readonly SessionId[],
  stored: readonly string[] | undefined,
  byId: SessionListState['byId'],
): SessionId[] {
  if (stored === undefined) return blankFirst(sessionIds, byId)
  const known = new Map(sessionIds.map(id => [id as string, id]))
  const ordered: SessionId[] = []
  const included = new Set<string>()
  for (const key of stored) {
    const id = known.get(key)
    if (id === undefined || included.has(key)) continue
    ordered.push(id)
    included.add(key)
  }
  return blankFirst([...sessionIds.filter(id => !included.has(id)), ...ordered], byId)
}

/** Newest update first with stable Session identity as the tie-break. */
function compareSessionRecency(a: SessionId, b: SessionId, byId: SessionListState['byId']): number {
  const aUpdatedAt = byId[a]?.updatedAt ?? Number.NEGATIVE_INFINITY
  const bUpdatedAt = byId[b]?.updatedAt ?? Number.NEGATIVE_INFINITY
  if (aUpdatedAt !== bUpdatedAt) return bUpdatedAt - aUpdatedAt
  return a < b ? -1 : 1
}

/** Reconcile one editable order account; the "latest" mode sorts it by last activity. */
function nextSessionOrderAccount({
  sessionIds, previousOrder, previousUpdatedAt, list, sortByRecency,
}: {
  sessionIds: readonly SessionId[]
  previousOrder: readonly string[] | undefined
  previousUpdatedAt: Readonly<Record<string, number>>
  list: SessionListState
  // "Latest" orders every device the same way: by each session's last activity, never by what this window saw first.
  sortByRecency: boolean
}): { order: SessionId[]; updatedAt: Record<string, number>; changed: boolean } {
  const reconciled = reconciledSessionOrder(sessionIds, previousOrder, list.byId)
  const order = sortByRecency
    ? blankFirst(reconciled.sort((a, b) => compareSessionRecency(a, b, list.byId)), list.byId)
    : reconciled
  const updatedAt: Record<string, number> = {}
  for (const id of sessionIds) {
    const session = list.byId[id]
    if (session !== undefined) updatedAt[id] = session.updatedAt
  }
  const orderChanged = previousOrder === undefined
    || order.length !== previousOrder.length
    || order.some((id, index) => id !== previousOrder[index])
  const timestampsChanged = Object.keys(updatedAt).length !== Object.keys(previousUpdatedAt).length
    || Object.entries(updatedAt).some(([id, timestamp]) => previousUpdatedAt[id] !== timestamp)
  return { order, updatedAt, changed: orderChanged || timestampsChanged }
}

/** In-flight root-row drag: source identity plus the current insert marker. */
interface DragState {
  /** Workspace id, or {@link UNGROUPED_KEY} for the browser-local loose-session account. */
  accountKey: string
  sessionId: SessionNode['id']
  /** Row the marker sits on and which half (insert above/below it). */
  over: { id: SessionNode['id']; half: 'before' | 'after' } | null
}

/** In-flight Workspace-row drag: source identity plus the current marker. */
interface WorkspaceDragState {
  workspaceId: WorkspaceId
  over: { id: WorkspaceId; half: 'before' | 'after' } | null
}

/** Resolve an insertion side from the full rendered workspace group. */
function workspaceGroupHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessions' | 'useSessionPendingInteraction' | 'startSession' | 'startPrivateSession' | 'newSessionHref' | 'open'
  | 'insertWorkspaceBefore' | 'insertSessionBefore' | 'publishGroupOrder' | 't'
> & {
  workspaces: readonly WorkspaceView[]
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Explicit persisted zero-or-five-session state by Workspace group. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's zero-or-five-session state. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Shared editable orders used by Workspace groups and the flat-list account. */
  sessionOrderByAccount: Readonly<Record<string, readonly string[]>>
  /** Last update timestamps observed for one-time recent-update promotions. */
  sessionUpdatedAtByAccount: Readonly<Record<string, Readonly<Record<string, number>>>>
  /** Replace one or more shared orders and their observed timestamps in a single store write. */
  syncSessionOrderAccounts: (updates: readonly SessionOrderAccountSync[]) => void
  /** Apply a drag to one shared order. */
  setSessionOrder: (accountKey: string, order: string[]) => void
  /** Registry-global archive set (hidden rows). */
  archivedSessionIds: readonly SessionNode['id'][]
  /** Leave out managed Workspace groups such as Automations. */
  hideManaged: boolean
  /** The trailing Archived section, or null while the view option hides it. */
  archivedSection: ReactNode
  /** Open the browser-owned rename dialog for a real Workspace group. */
  onRenameRequest: (workspaceId: WorkspaceId, currentTitle: string) => void
  /** Open the browser-owned delete-confirmation dialog for a real Workspace group. */
  onDeleteRequest: (workspaceId: WorkspaceId, currentTitle: string) => void
  /** Ask for a folder of this device for a Workspace that has none here. */
  onBindRequest: (workspaceId: WorkspaceId) => void
  /** Open the Send a copy dialog for a Workspace; absent where this deployment cannot send copies. */
  onSendCopyRequest?: ((workspaceId: WorkspaceId, title: string) => void) | undefined
  /** Open the Transfer dialog; absent where Send a copy is. */
  onTransferRequest?: ((workspaceId: WorkspaceId, title: string) => void) | undefined
  /** The shared Workspaces the reader owns with at least one other member, which Transfer hands to a member. */
  handOverable: ReadonlySet<WorkspaceId>
  /** Open the Work together dialog; absent where Send a copy is. */
  onTogetherRequest?: ((workspaceId: WorkspaceId, title: string) => void) | undefined
  /** Ask the Host to install Git for a Workspace whose repository waits for it. */
  onInstallGitRequest: (workspaceId: WorkspaceId) => void
  /** Open the comparison of a Workspace's files that have two versions. */
  onCompareRequest: (workspaceId: WorkspaceId, title: string) => void
  /** Session order behavior: fixed after edits, or additionally promoted by user activity. */
  orderBy: SessionOrderBy
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
}

/** The session tree; unmounting drops the sessions subscription and expand-all state. */
function SessionTree({
  useSessions, useSessionPendingInteraction, startSession, startPrivateSession, newSessionHref, open, workspaces,
  archivedSessionIds, hideManaged, archivedSection,
  workspaceReady,
  onRenameRequest, onDeleteRequest, onBindRequest, onSendCopyRequest, onTransferRequest, handOverable, onTogetherRequest,
  onInstallGitRequest, onCompareRequest,
  insertWorkspaceBefore, insertSessionBefore, publishGroupOrder, orderBy,
  groupExpansion, setGroupExpanded,
  sessionOrderByAccount, sessionUpdatedAtByAccount, syncSessionOrderAccounts, setSessionOrder, t,
  revealSessionId, onSessionRevealed,
}: SessionTreeProps) {
  const list = useSessions(s => s)
  const pendingInteractions = useSessionPendingInteraction(s => s)
  const current = list.current
  const revealOwner = revealSessionId === undefined || !workspaceReady || archivedSessionIds.includes(revealSessionId)
    ? undefined
    : owningGroupKey(workspaces, revealSessionId)
  // A New Session is selected as soon as the Host creates it, before the
  // Workspace list carries its membership; until then it sits in the ungrouped
  // bucket at the foot of the tree, so its reveal waits for its Workspace.
  const revealGroup = revealOwner === UNGROUPED_KEY && revealSessionId !== undefined
    && list.byId[revealSessionId]?.blank === true
    ? undefined
    : revealOwner
  const [expandedSessionGroups, setExpandedSessionGroups] = useState<string[]>([])
  // The shared project's Workspace whose New Session asks whether the chat is shared or private.
  const [newChatTarget, setNewChatTarget] = useState<NewChatTarget | null>(null)
  // Transient drag marker state; the selected mode owns the resulting order.
  const [drag, setDrag] = useState<DragState | null>(null)
  const sessionDropCommitted = useRef(false)
  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)
  const workspaceDropCommitted = useRef(false)
  const nativeDragActive = drag !== null || workspaceDrag !== null
  useNativeDragAcceptance(nativeDragActive)
  // An archived selection shows in the Archived section, so its Workspace group does not unfold for it.
  const currentGroup = current === undefined || !workspaceReady || archivedSessionIds.includes(current)
    ? undefined
    : owningGroupKey(workspaces, current)
  useEffect(() => {
    if (current === undefined || currentGroup === undefined || Object.hasOwn(groupExpansion, currentGroup)) return
    setGroupExpanded(currentGroup, true)
  }, [current, currentGroup, setGroupExpanded, groupExpansion])
  const expandedGroups = useMemo(
    () => Object.entries(groupExpansion).filter(([, expanded]) => expanded).map(([key]) => key),
    [groupExpansion],
  )
  const ungroupedSessionIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter((id: SessionId) => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  useEffect(() => {
    if (list.phase !== 'ready') return
    const accounts = [
      ...workspaces.map(workspace => ({
        key: workspace.workspaceId as string,
        sessionIds: workspace.sessionIds.filter(id => list.byId[id] !== undefined),
      })),
      { key: UNGROUPED_KEY, sessionIds: ungroupedSessionIds },
    ]
    const updates: SessionOrderAccountSync[] = []
    for (const { key, sessionIds } of accounts) {
      const previousOrder = sessionOrderByAccount[key]
      const previousUpdatedAt = sessionUpdatedAtByAccount[key] ?? {}
      const next = nextSessionOrderAccount({
        sessionIds,
        previousOrder,
        previousUpdatedAt,
        list,
        sortByRecency: orderBy === 'updated',
      })
      if (next.changed) {
        updates.push({
          accountKey: key,
          order: next.order.map(id => id as string),
          updatedAt: next.updatedAt,
        })
      }
    }
    if (updates.length > 0) syncSessionOrderAccounts(updates)
  }, [list, orderBy, sessionOrderByAccount, sessionUpdatedAtByAccount, syncSessionOrderAccounts, ungroupedSessionIds, workspaces])
  const orderedWorkspaces = useMemo(() => {
    return workspaces.map((workspace) => {
      const stored = sessionOrderByAccount[workspace.workspaceId as string]
      const sessionIds = reconciledSessionOrder(workspace.sessionIds, stored, list.byId)
      return { ...workspace, sessionIds }
    })
  }, [list.byId, sessionOrderByAccount, workspaces])
  const orderedUngroupedSessionIds = useMemo(
    () => reconciledSessionOrder(ungroupedSessionIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId),
    [list.byId, sessionOrderByAccount, ungroupedSessionIds],
  )
  // Group order follows the session order mode: activity ranks the groups while
  // the list is ordered by last update, and the durable registry order — what a
  // drag writes — stands while it is ordered manually, below the managed groups.
  const groupOrder = useMemo(
    () => (orderBy === 'updated' ? orderGroupsByRecency(orderedWorkspaces, list) : managedFirst(orderedWorkspaces)),
    [orderBy, orderedWorkspaces, list],
  )
  const groupOrderKey = groupOrder.map(workspace => workspace.workspaceId).join('\u0000')
  useEffect(() => {
    publishGroupOrder(groupOrder.map(workspace => workspace.workspaceId))
    // The key carries the order; a new array with the same ids publishes nothing.
  }, [groupOrderKey, publishGroupOrder])
  const groups = useMemo(
    () => deriveGroups(list, groupOrder, archivedSessionIds, pendingInteractions, {
      expandedGroups,
      hideManaged,
      ...(sessionOrderByAccount[UNGROUPED_KEY] === undefined
        ? {}
        : { ungroupedOrder: sessionOrderByAccount[UNGROUPED_KEY] }),
    }),
    [list, groupOrder, archivedSessionIds, pendingInteractions, expandedGroups, hideManaged, sessionOrderByAccount],
  )
  useEffect(() => {
    if (revealGroup === undefined || groupExpansion[revealGroup] === true) return
    setGroupExpanded(revealGroup, true)
  }, [groupExpansion, revealGroup, setGroupExpanded])
  useEffect(() => {
    if (revealSessionId === undefined || revealGroup === undefined) return
    const group = groups.find(candidate => candidate.key === revealGroup)
    if (group === undefined || !group.expanded || !group.sessions.some(row => row.id === revealSessionId)) return
    if (collapsedSessionRows(group.sessions).rows.some(row => row.id === revealSessionId)) return
    setExpandedSessionGroups(keys => keys.includes(revealGroup) ? keys : [...keys, revealGroup])
  }, [groups, revealGroup, revealSessionId])
  const commitSessionDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    const group = groups.find(candidate => candidate.key === activeDrag.accountKey)
    if (group === undefined) return
    const sessionsExpanded = expandedSessionGroups.includes(group.key)
    const renderedSessions = sessionsExpanded ? group.sessions : collapsedSessionRows(group.sessions).rows
    const targetIndex = renderedSessions.findIndex(session => session.id === over.id)
    if (targetIndex === -1) return
    const sourceIndex = renderedSessions.findIndex(session => session.id === activeDrag.sessionId)
    if (over.id === activeDrag.sessionId) return
    const withoutSource = renderedSessions.filter(session => session.id !== activeDrag.sessionId)
    const targetWithoutSourceIndex = withoutSource.findIndex(session => session.id === over.id)
    if (targetWithoutSourceIndex === -1) return
    const visibleInsertAt = over.half === 'before' ? targetWithoutSourceIndex : targetWithoutSourceIndex + 1
    if (sourceIndex !== -1 && visibleInsertAt === sourceIndex) return
    const accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY
      ? orderedUngroupedSessionIds
      : orderedWorkspaces.find(workspace => workspace.workspaceId === activeDrag.accountKey)?.sessionIds
    if (accountSessionIds === undefined) return
    const nextOrder = accountSessionIds.filter(id => id !== activeDrag.sessionId)
    let anchor: SessionId | undefined
    if (sessionsExpanded) {
      anchor = over.half === 'before' ? over.id : renderedSessions[targetIndex + 1]?.id
    } else {
      // A collapsed group may render the blank row after hidden ordinary rows.
      // Place the source at the visible boundary before those hidden account members.
      const previousVisible = withoutSource[visibleInsertAt - 1]?.id
      if (previousVisible === undefined) {
        anchor = nextOrder[0]
      } else {
        const previousIndex = nextOrder.indexOf(previousVisible)
        if (previousIndex === -1) return
        anchor = nextOrder[previousIndex + 1]
      }
    }
    const insertAt = anchor === undefined ? nextOrder.length : nextOrder.indexOf(anchor)
    nextOrder.splice(insertAt === -1 ? nextOrder.length : insertAt, 0, activeDrag.sessionId)
    if (!sessionsExpanded && sourceIndex !== -1) {
      const nodes = new Map(group.sessions.map(node => [node.id, node]))
      const nextGroup = nextOrder.flatMap((id) => {
        const node = nodes.get(id)
        return node === undefined ? [] : [node]
      })
      if (!collapsedSessionRows(nextGroup).rows.some(node => node.id === activeDrag.sessionId)) return
    }
    setSessionOrder(activeDrag.accountKey, nextOrder.map(id => id as string))
    if (orderBy === 'updated' || activeDrag.accountKey === UNGROUPED_KEY) return
    insertSessionBefore(activeDrag.accountKey as WorkspaceId, activeDrag.sessionId, anchor).catch((reason: unknown) => {
      console.warn('session reorder rejected:', reason)
    })
  }
  // The rows' drag functions may be those of an earlier draw (SessionNodeItem).
  const latestDrag = useRef({ drag, commitSessionDrag })
  latestDrag.current = { drag, commitSessionDrag }
  const commitWorkspaceDrag = (
    activeDrag: WorkspaceDragState,
    over: NonNullable<WorkspaceDragState['over']>,
  ): void => {
    if (workspaceDropCommitted.current) return
    workspaceDropCommitted.current = true
    setWorkspaceDrag(null)
    const rowIndex = workspaces.findIndex(workspace => workspace.workspaceId === over.id)
    if (rowIndex === -1) return
    const anchor = over.half === 'before' ? over.id : workspaces[rowIndex + 1]?.workspaceId
    if (anchor === activeDrag.workspaceId) return
    const sourceIndex = workspaces.findIndex(workspace => workspace.workspaceId === activeDrag.workspaceId)
    const anchorIndex = anchor === undefined
      ? workspaces.length
      : workspaces.findIndex(workspace => workspace.workspaceId === anchor)
    if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return
    insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason: unknown) => {
      console.warn('workspace reorder rejected:', reason)
    })
  }
  const workspaceDropAtListStart = groups[0]?.workspaceId !== undefined
    && workspaceDrag?.over?.id === groups[0].workspaceId
    && workspaceDrag.over.half === 'before'

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      {workspaceDropAtListStart && <span className={css.listTopDropIndicator} aria-hidden="true" />}
      <div
        className={clsx(css.list, workspaceDropAtListStart && css.listTopDropActive)}
        role="tree"
        aria-label={t('section.sessions')}
      >
        {groups.length === 0 && archivedSection === null && (
          <div className={css.empty}>{t('empty.none')}</div>
        )}
        {groups.map((group) => {
          const workspaceId = group.workspaceId
          const collapsed = collapsedSessionRows(group.sessions)
          const sessionsExpanded = expandedSessionGroups.includes(group.key)
          const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId
            ? workspaceDrag.over.half
            : null
          const workspaceDragProps = workspaceId === undefined || orderBy !== 'manual' ? undefined : {
            start: () => {
              workspaceDropCommitted.current = false
              setWorkspaceDrag({ workspaceId, over: null })
            },
            end: () => {
              if (workspaceDrag?.over !== null && workspaceDrag?.over !== undefined) {
                commitWorkspaceDrag(workspaceDrag, workspaceDrag.over)
              } else {
                setWorkspaceDrag(null)
              }
              workspaceDropCommitted.current = false
            },
          }
          const hoverWorkspace = workspaceId === undefined
            ? undefined
            : (half: 'before' | 'after') => {
              setWorkspaceDrag(active => active === null
                ? active
                : { ...active, over: { id: workspaceId, half } })
            }
          const dropWorkspace = workspaceId === undefined
            ? undefined
            : (half: 'before' | 'after') => {
              if (workspaceDrag === null) return
              commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half })
            }
          return (
          // Group section: header row + expanded top-level session rows. The
          // inter-group breathing room is the section's own margin
          // (WorkspaceBrowser.module.css).
            <div
              key={group.key}
              className={clsx(
                css.groupSection,
                workspaceMarker === 'before' && css.workspaceDropBefore,
                workspaceMarker === 'after' && css.workspaceDropAfter,
              )}
              onDragOver={workspaceDrag === null || hoverWorkspace === undefined
                ? undefined
                : (e) => {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  hoverWorkspace(workspaceGroupHalf(e))
                }}
              onDrop={workspaceDrag === null || dropWorkspace === undefined
                ? undefined
                : (e) => {
                  e.preventDefault()
                  dropWorkspace(workspaceGroupHalf(e))
                }}
            >
              <ProjectRowItem
                group={group}
                t={t}
                onToggle={() => {
                  if (group.expanded) {
                    setExpandedSessionGroups(keys => keys.filter(key => key !== group.key))
                  }
                  setGroupExpanded(group.key, !group.expanded)
                }}
                onCreate={() => {
                  // An explicit Workspace starts or reuses its chat; the
                  // ungrouped bucket renders no create control, so this is a
                  // real one. In a shared project's Workspace the reader first
                  // picks whether the chat is shared or private.
                  setGroupExpanded(group.key, true)
                  if (group.shared && group.workspaceId !== undefined) {
                    setNewChatTarget({ workspaceId: group.workspaceId, title: group.label })
                  } else startSession(group.workspaceId)
                }}
                newSessionHref={newSessionHref}
                drag={group.isBuiltIn ? undefined : workspaceDragProps}
                // A built-in workspace offers no actions: it cannot be renamed,
                // deleted, or moved, so a menu would present only choices that
                // fail. Its row is part of the product, not a reader-owned entry.
                actions={group.workspaceId === undefined || group.isBuiltIn
                  ? undefined
                  : {
                    rename: () => {
                    /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                      if (group.workspaceId !== undefined) onRenameRequest(group.workspaceId, group.label)
                    },
                    delete: () => {
                    /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                      if (group.workspaceId !== undefined) onDeleteRequest(group.workspaceId, group.label)
                    },
                    bind: () => {
                    /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                      if (group.workspaceId !== undefined) onBindRequest(group.workspaceId)
                    },
                    // A copy carries the Workspace's folder, so a Workspace without one on this device has none to send.
                    sendCopy: onSendCopyRequest === undefined || group.remote || group.cwd === undefined
                      ? undefined
                      : () => {
                        /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                        if (group.workspaceId !== undefined) onSendCopyRequest(group.workspaceId, group.label)
                      },
                    // A transfer carries the folder as a copy does; a shared project's folder is no one member's to give away,
                    // but its owner may hand the whole project to another member, whose copy it already has.
                    transfer: onTransferRequest === undefined || (group.shared
                      ? !handOverable.has(group.workspaceId)
                      : group.remote || group.cwd === undefined)
                      ? undefined
                      : () => {
                        /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                        if (group.workspaceId !== undefined) onTransferRequest(group.workspaceId, group.label)
                      },
                    // Working together shares the Workspace's folder, as a copy carries it.
                    together: onTogetherRequest === undefined || group.remote || group.cwd === undefined
                      ? undefined
                      : () => {
                        /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                        if (group.workspaceId !== undefined) onTogetherRequest(group.workspaceId, group.label)
                      },
                    installGit: () => {
                    /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                      if (group.workspaceId !== undefined) onInstallGitRequest(group.workspaceId)
                    },
                    compare: () => {
                    /* v8 ignore next -- narrowing guard: the actions object exists only for real-workspace groups. */
                      if (group.workspaceId !== undefined) onCompareRequest(group.workspaceId, group.label)
                    },
                  }}
              />
              <GroupFold open={group.expanded}>
                <OverflowRows sessions={group.sessions} expanded={sessionsExpanded} render={(node) => {
                // Session drag never leaves its group. Ungrouped writes only the
                // browser-local account; real Workspaces may also write Host order.
                  const sameGroupDrag = drag !== null && drag.accountKey === group.key
                  const dragProps = {
                    start: () => {
                      sessionDropCommitted.current = false
                      setDrag({ accountKey: group.key, sessionId: node.id, over: null })
                    },
                    active: sameGroupDrag,
                    marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
                    hover: (half: 'before' | 'after') => {
                    /* v8 ignore next -- narrowing guard: Rows gates hover on `active`, which is false while the drag state is null. */
                      setDrag(d => (d === null ? d : { ...d, over: { id: node.id, half } }))
                    },
                    drop: (half: 'before' | 'after') => {
                      const latest = latestDrag.current
                      /* v8 ignore next -- narrowing guard: Rows gates drop on `active`, which is false while the drag state is null. */
                      if (latest.drag === null) return
                      latest.commitSessionDrag(latest.drag, { id: node.id, half })
                    },
                    end: () => {
                      const latest = latestDrag.current
                      if (latest.drag?.over != null) latest.commitSessionDrag(latest.drag, latest.drag.over)
                      else setDrag(null)
                      sessionDropCommitted.current = false
                    },
                  }
                  return (
                    <SessionNodeItem
                      key={node.id}
                      node={node}
                      currentId={current}
                      onOpen={open}
                      onReveal={node.id === revealSessionId && group.key === revealGroup
                        ? () => { onSessionRevealed(node.id) }
                        : undefined}
                      drag={orderBy === 'manual' ? dragProps : undefined}
                      t={t}
                    />
                  )
                }} />
                {collapsed.hiddenCount > 0 && (
                  <SessionOverflowToggle
                    expanded={sessionsExpanded}
                    onToggle={() => { setExpandedSessionGroups(keys => toggled(keys, group.key)) }}
                    t={t}
                  />
                )}
              </GroupFold>
            </div>
          )
        })}
        {archivedSection}
      </div>
      <NewChatChoice
        target={newChatTarget}
        onClose={() => { setNewChatTarget(null) }}
        startSession={startSession}
        startPrivateSession={startPrivateSession}
        t={t}
      />
    </div>
  )
}

/**
 * A group's session rows: they fold out under the group's row when it
 * expands and fold away when it collapses. The tree empties a collapsed
 * group's sessions at once, so the folding-away body draws the rows it last
 * showed. A group the sidebar mounts expanded shows its rows without motion;
 * only a fold toggled while mounted animates. It also folds the rows past the
 * overflow control (OverflowRows).
 * @param props.open - whether the group is expanded.
 * @param props.children - the session rows and the overflow toggle.
 * @returns the fold, or null while the group is collapsed.
 */
function GroupFold({ open, children }: { open: boolean; children: ReactNode }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const { present, props } = useLeaveAnimation(open, ref)
  const lastOpen = useRef<ReactNode>(children)
  if (open) lastOpen.current = children
  const [toggled, setToggled] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    setToggled(true)
  }
  // The animated height is the part of the rows on screen, from the fold's
  // top to the window's bottom, measured as the fold opens or starts to close.
  useLayoutEffect(() => {
    const fold = ref.current
    if (fold === null || !toggled) return
    const visible = Math.min(fold.scrollHeight, window.innerHeight - fold.getBoundingClientRect().top)
    fold.style.setProperty('--avn-fold-height', `${String(Math.max(0, visible))}px`)
  }, [open, toggled])
  if (!present) return null
  return (
    <div ref={ref} className={css.fold} data-toggled={toggled ? '' : undefined} {...props}>
      <div className={css.foldBody}>{open ? children : lastOpen.current}</div>
    </div>
  )
}

/**
 * The trailing Archived section: one folder row over every archived Session,
 * newest update first or newest archive first according to the view mode.
 * Rows open read-only, behind the conversation's Unarchive bar;
 * they are not draggable because the section keeps no order of its own.
 */
function ArchivedSection({
  useSessions, useSessionPendingInteraction, archivedSessionIds, hidden, expanded, onToggle,
  open, revealSessionId, onSessionRevealed, orderBy, t,
}: Pick<
  SessionTreeProps,
  | 'useSessions' | 'useSessionPendingInteraction' | 'archivedSessionIds' | 'open'
  | 'revealSessionId' | 'onSessionRevealed' | 'orderBy' | 't'
> & {
  /** Sessions a view option leaves out, such as managed Workspace members. */
  hidden: ReadonlySet<SessionId>
  /** Persisted fold state of the section. */
  expanded: boolean
  onToggle: () => void
}) {
  const list = useSessions(s => s)
  const pendingInteractions = useSessionPendingInteraction(s => s)
  const rows = useMemo(
    () => {
      const archived = deriveArchived(list, archivedSessionIds, pendingInteractions, hidden)
      if (orderBy === 'updated') return archived
      const byId = new Map(archived.map(row => [row.id, row]))
      return [...archivedSessionIds].reverse().flatMap((id) => {
        const row = byId.get(id)
        return row === undefined ? [] : [row]
      })
    },
    [list, archivedSessionIds, pendingInteractions, hidden, orderBy],
  )
  const group: GroupNode = {
    key: ARCHIVED_KEY,
    workspaceId: undefined,
    isBuiltIn: true,
    managed: true,
    remote: false,
    shared: false,
    files: null,
    cwd: undefined,
    createdAt: undefined,
    label: '',
    bucket: 'archived',
    sessionCount: rows.length,
    expanded,
    containsCurrent: list.current !== undefined && rows.some(row => row.id === list.current),
    sessions: expanded ? rows : [],
  }
  return (
    <TrailingSection
      group={group} rows={rows} currentId={list.current} onToggle={onToggle} open={open}
      revealSessionId={revealSessionId} onSessionRevealed={onSessionRevealed} t={t}
    />
  )
}

/**
 * One trailing folder section of Session rows, such as Archived or Trash: the
 * section row, rows of its own between that row and the Sessions, and the
 * Session rows behind the show-all button once they pass the collapsed count.
 */
function TrailingSection({
  group, rows, currentId, onToggle, menu, open, revealSessionId, onSessionRevealed, t, children,
}: Pick<SessionTreeProps, 'open' | 'revealSessionId' | 'onSessionRevealed' | 't'> & {
  /** The section row; its `expanded` decides whether anything below it shows. */
  group: GroupNode
  /** The section's Session rows, in display order. */
  rows: readonly SessionNode[]
  currentId: SessionId | undefined
  onToggle: () => void
  /** The section row's menu, if it has one. */
  menu?: ComponentProps<typeof ProjectRowItem>['menu']
  /** Rows shown above the Session rows while the section is open. */
  children?: ReactNode
}) {
  const [showAll, setShowAll] = useState(false)
  const collapsed = collapsedSessionRows(rows)
  return (
    <div className={css.groupSection}>
      <ProjectRowItem
        group={group}
        t={t}
        onToggle={() => {
          if (group.expanded) setShowAll(false)
          onToggle()
        }}
        onCreate={() => {}}
        newSessionHref={() => ({ href: '', sessionId: '' as SessionId })}
        menu={menu}
      />
      <GroupFold open={group.expanded}>
        {children}
        <SessionRows
          sessions={rows} expanded={showAll} currentId={currentId} open={open}
          revealSessionId={revealSessionId} onSessionRevealed={onSessionRevealed} t={t}
        />
        {collapsed.hiddenCount > 0 && (
          <SessionOverflowToggle expanded={showAll} onToggle={() => { setShowAll(v => !v) }} t={t} />
        )}
      </GroupFold>
    </div>
  )
}

/**
 * The trailing Trash section: one folder row over every trashed Workspace and
 * Session, the most recently trashed first. A trashed Workspace is one row
 * whose menu restores it or deletes it for good; a trashed Session opens
 * read-only, behind the conversation's Restore bar. The section row's menu
 * empties the Trash.
 */
function TrashSection({
  useSessions, useSessionPendingInteraction, trashedSessions, trashedWorkspaces, hidden, expanded, onToggle,
  open, revealSessionId, onSessionRevealed, onRestoreWorkspace, onDeleteWorkspace, onEmpty, t,
}: Pick<
  SessionTreeProps,
  | 'useSessions' | 'useSessionPendingInteraction' | 'open' | 'revealSessionId' | 'onSessionRevealed' | 't'
> & {
  /** The Sessions in the Trash, oldest first. */
  trashedSessions: readonly WorkspaceTrashedSession[]
  /** The Workspaces in the Trash. */
  trashedWorkspaces: readonly WorkspaceView[]
  /** Sessions a view option leaves out, such as managed Workspace members. */
  hidden: ReadonlySet<SessionId>
  /** Persisted fold state of the section. */
  expanded: boolean
  onToggle: () => void
  onRestoreWorkspace: (workspaceId: WorkspaceId) => void
  onDeleteWorkspace: (workspaceId: WorkspaceId, title: string) => void
  onEmpty: () => void
}) {
  const list = useSessions(s => s)
  const pendingInteractions = useSessionPendingInteraction(s => s)
  const rows = useMemo(
    () => {
      const ids = [...trashedSessions].reverse().map(entry => entry.sessionId)
      const byId = new Map(deriveArchived(list, ids, pendingInteractions, hidden).map(row => [row.id, row]))
      return ids.flatMap((id) => {
        const row = byId.get(id)
        return row === undefined ? [] : [row]
      })
    },
    [list, trashedSessions, pendingInteractions, hidden],
  )
  const workspaceRows = useMemo(
    () => [...trashedWorkspaces].sort((a, b) => (b.trashedAt ?? '').localeCompare(a.trashedAt ?? '')),
    [trashedWorkspaces],
  )
  const group: GroupNode = {
    key: TRASH_KEY,
    workspaceId: undefined,
    isBuiltIn: true,
    managed: true,
    remote: false,
    shared: false,
    files: null,
    cwd: undefined,
    createdAt: undefined,
    label: '',
    bucket: 'trash',
    sessionCount: rows.length + workspaceRows.length,
    expanded,
    containsCurrent: list.current !== undefined && rows.some(row => row.id === list.current),
    sessions: expanded ? rows : [],
  }
  const empty = rows.length === 0 && workspaceRows.length === 0
  return (
    <TrailingSection
      group={group} rows={rows} currentId={list.current} onToggle={onToggle} open={open}
      revealSessionId={revealSessionId} onSessionRevealed={onSessionRevealed} t={t}
      menu={empty
        ? undefined
        : {
          items: [{ id: 'empty', label: t('trash.empty'), icon: <IconTrashOutline16 /> }],
          onSelect: (id) => { if (id === 'empty') onEmpty() },
        }}
    >
      {workspaceRows.map(workspace => (
        <ProjectRowItem
          key={workspace.workspaceId}
          group={{
            key: workspace.workspaceId,
            workspaceId: workspace.workspaceId,
            isBuiltIn: false,
            managed: true,
            remote: false,
            shared: false,
            files: null,
            cwd: undefined,
            createdAt: undefined,
            label: workspace.title,
            sessionCount: 0,
            expanded: false,
            containsCurrent: false,
            sessions: [],
          }}
          t={t}
          onToggle={() => {}}
          onCreate={() => {}}
          newSessionHref={() => ({ href: '', sessionId: '' as SessionId })}
          menu={{
            items: [
              { id: 'restore', label: t('trash.restore'), icon: <IconLucideRotateCcw /> },
              { id: 'delete', label: t('trash.deleteForever'), icon: <IconTrashOutline16 /> },
            ],
            onSelect: (id) => {
              if (id === 'restore') onRestoreWorkspace(workspace.workspaceId)
              else if (id === 'delete') onDeleteWorkspace(workspace.workspaceId, workspace.title)
            },
          }}
        />
      ))}
    </TrailingSection>
  )
}

/**
 * The status body: Needs input, Working, and Completed work, each a folder over
 * the Sessions doing that right now. Membership is derived, so a row moves to
 * its bucket on its own when its Session starts, waits on the reader, or
 * settles; the buckets keep no hand order of their own, so their rows are not
 * draggable. A bucket reads as open until the reader folds it, and a fold holds
 * whatever the selection does.
 */
function StatusList({
  useSessions, useSessionPendingInteraction, open,
  archivedSessionIds, hidden, archivedSection, groupExpansion, setGroupExpanded,
  revealSessionId, onSessionRevealed, t,
}: Pick<
  SessionTreeProps,
  | 'useSessions' | 'useSessionPendingInteraction' | 'open'
  | 'archivedSessionIds' | 'revealSessionId' | 'onSessionRevealed'
  | 'archivedSection' | 't'
> & {
  /** Sessions a view option leaves out, such as managed Workspace members. */
  hidden: ReadonlySet<SessionId>
  /** Explicit fold state keyed by group identity, shared with the Workspace tree. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one bucket's fold state. */
  setGroupExpanded: (key: string, expanded: boolean) => void
}) {
  const list = useSessions(s => s)
  const pendingInteractions = useSessionPendingInteraction(s => s)
  const buckets = useMemo(
    () => deriveStatusBuckets(list, archivedSessionIds, pendingInteractions, hidden, groupExpansion),
    [list, archivedSessionIds, pendingInteractions, hidden, groupExpansion],
  )
  const [expandedBuckets, setExpandedBuckets] = useState<string[]>([])
  useEffect(() => {
    if (revealSessionId === undefined) return
    const bucket = buckets.find(candidate => candidate.sessions.some(row => row.id === revealSessionId))
    if (bucket === undefined) return
    if (collapsedSessionRows(bucket.sessions).rows.some(row => row.id === revealSessionId)) return
    setExpandedBuckets(keys => keys.includes(bucket.key) ? keys : [...keys, bucket.key])
  }, [buckets, revealSessionId])
  const empty = buckets.every(bucket => bucket.sessionCount === 0)
  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list} role="tree" aria-label={t('section.sessions')}>
        {empty && archivedSection === null && (
          <div className={css.empty}>{t('empty.none')}</div>
        )}
        {!empty && buckets.map((bucket) => {
          const sessionsExpanded = expandedBuckets.includes(bucket.key)
          const collapsed = collapsedSessionRows(bucket.sessions)
          return (
            <div key={bucket.key} className={css.groupSection}>
              <ProjectRowItem
                group={bucket}
                t={t}
                onToggle={() => {
                  if (bucket.expanded) setExpandedBuckets(keys => keys.filter(key => key !== bucket.key))
                  setGroupExpanded(bucket.key, !bucket.expanded)
                }}
                // A status bucket is not a Workspace: it mints no chat, so the
                // row renders no create control and never calls this.
                onCreate={() => {}}
                newSessionHref={() => ({ href: '', sessionId: '' as SessionId })}
              />
              <GroupFold open={bucket.expanded}>
                <SessionRows
                  sessions={bucket.sessions} expanded={sessionsExpanded} currentId={list.current} open={open}
                  revealSessionId={revealSessionId} onSessionRevealed={onSessionRevealed} t={t}
                />
                {collapsed.hiddenCount > 0 && (
                  <SessionOverflowToggle
                    expanded={sessionsExpanded}
                    onToggle={() => { setExpandedBuckets(keys => toggled(keys, bucket.key)) }}
                    t={t}
                  />
                )}
              </GroupFold>
            </div>
          )
        })}
        {archivedSection}
      </div>
    </div>
  )
}

/** A shared project's Workspace a New Session is about to start in. */
interface NewChatTarget {
  readonly workspaceId: WorkspaceId
  readonly title: string
}

/**
 * Ask whether a New Session in a shared project's Workspace is shared with the project's members or private to the
 * reader, and start it as picked.
 * @param props - the Workspace asked about (null keeps the dialog closed), the close after a start, the dismissal
 * without one (the close by default), the two starts, and the locale seat.
 * @returns the dialog.
 */
function NewChatChoice({ target, onClose, onDismiss = onClose, startSession, startPrivateSession, t }: {
  target: NewChatTarget | null
  onClose: () => void
  onDismiss?: () => void
  startSession: (workspaceId: WorkspaceId) => void
  startPrivateSession: (workspaceId: WorkspaceId) => void
  t: WorkspaceBrowserProps['t']
}) {
  return (
    <Modal
      open={target !== null}
      onClose={onDismiss}
      closeLabel={t('close')}
      title={t('newChat.title')}
      {...target === null ? {} : { description: t('newChat.desc', { name: target.title }) }}
      footer={(
        <>
          <Button
            variant="outline"
            onClick={() => {
              if (target !== null) startPrivateSession(target.workspaceId)
              onClose()
            }}
          >
            {t('newChat.private')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              if (target !== null) startSession(target.workspaceId)
              onClose()
            }}
          >
            {t('newChat.shared')}
          </Button>
        </>
      )}
    />
  )
}

/**
 * One Workspace in the New Session choice: a real anchor, as a Workspace row's
 * New Session link is, so middle click and "Open link in new window" stay the
 * browser's while a plain press starts the chat in this Workspace.
 * @param props - the Workspace title, the address minter, and the plain-press start.
 * @returns the link.
 */
function WorkspaceChoiceLink({ title, newSessionHref, onStart }: {
  title: string
  newSessionHref: () => { href: string; sessionId: SessionId }
  onStart: () => void
}) {
  // Held still while the dialog shows, so the address can be copied or opened deliberately.
  const [href, setHref] = useState(() => newSessionHref().href)
  return (
    <a
      className={css.workspaceChoice}
      href={href}
      onClick={(event) => {
        if (!isPlainActivation(event)) return
        event.preventDefault()
        onStart()
        setHref(newSessionHref().href)
      }}
    >
      <IconLucideFolder className={css.workspaceChoiceIcon} />
      <span className={css.workspaceChoiceTitle}>{title}</span>
    </a>
  )
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  useSessions,
  useSessionPendingInteraction,
  useWorkspaces,
  useStore,
  actions,
  useSessionDialogRequest,
  startSession,
  startPrivateSession,
  newSessionHref,
  open,
  renameSession,
  clearSessionDialogRequest,
  useWorkspaceChoiceRequest,
  clearWorkspaceChoiceRequest,
  renameWorkspace,
  deleteWorkspace,
  bindWorkspace,
  canSendCopy,
  sendCopy,
  transfer,
  together,
  getWorkspaceFiles,
  listConflicts,
  resolveConflict,
  insertWorkspaceBefore,
  deleteSession,
  trashSession,
  restoreWorkspace,
  trashWorkspace,
  emptyTrash,
  insertSessionBefore,
  publishGroupOrder,
  t,
}: WorkspaceBrowserProps) {
  const allWorkspaces = useWorkspaces(state => state.items)
  const trashedSessions = useWorkspaces(state => state.trashedSessions)
  // A trashed Workspace and every trashed Session show only in the Trash section.
  const workspaces = useMemo(() => allWorkspaces.filter(workspace => workspace.trashedAt === null), [allWorkspaces])
  const trashedWorkspaces = useMemo(() => allWorkspaces.filter(workspace => workspace.trashedAt !== null), [allWorkspaces])
  const trashHidden = useMemo(() => trashHiddenSessionIds(allWorkspaces, trashedSessions), [allWorkspaces, trashedSessions])
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const allArchivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const archivedSessionIds = useMemo(
    () => allArchivedSessionIds.filter(id => !trashHidden.has(id)),
    [allArchivedSessionIds, trashHidden],
  )
  // Every Session the Workspace groups and status buckets leave out: archived or in the Trash.
  const unlistedSessionIds = useMemo(() => [...archivedSessionIds, ...trashHidden], [archivedSessionIds, trashHidden])
  const showTrash = useStore(s => s.showTrash)
  const groupBy = useStore(s => s.groupBy)
  const orderBy = useStore(s => s.orderBy)
  const showAutomations = useStore(s => s.showAutomations)
  const showArchived = useStore(s => s.showArchived)
  const groupExpansion = useStore(s => s.groupExpansion)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  const sessionUpdatedAtByAccount = useStore(s => s.sessionUpdatedAtByAccount)
  const currentBlankSessionId = useSessions((state) => {
    const current = state.current
    return current !== undefined && state.byId[current]?.blank === true ? current : undefined
  })
  const currentBlankAccount = currentBlankSessionId === undefined
    || workspacePhase !== 'ready'
    ? undefined
    : owningGroupKey(workspaces, currentBlankSessionId)
  const promotedBlank = useRef<{ sessionId: SessionId; accountKey: string } | undefined>(undefined)
  useEffect(() => {
    if (currentBlankSessionId === undefined || currentBlankAccount === undefined) {
      promotedBlank.current = undefined
      return
    }
    const promoted = promotedBlank.current
    if (promoted !== undefined && promoted.sessionId === currentBlankSessionId
      && promoted.accountKey === currentBlankAccount) return
    promotedBlank.current = { sessionId: currentBlankSessionId, accountKey: currentBlankAccount }
    const previous = sessionOrderByAccount[currentBlankAccount] ?? []
    actions.setSessionOrder(currentBlankAccount, [
      currentBlankSessionId,
      ...previous.filter(id => id !== currentBlankSessionId),
    ])
  }, [actions.setSessionOrder, currentBlankAccount, currentBlankSessionId, sessionOrderByAccount])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      ARCHIVED_KEY,
      TRASH_KEY,
      ...Object.values(STATUS_BUCKET_KEYS),
      ...workspaces.map(workspace => workspace.workspaceId as string),
    ])
  }, [actions.retainAccountKeys, workspacePhase, workspaces])
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const composingRef = useRef(false)

  const acknowledgeSessionReveal = (sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }
  // A selection can land on a row the tree never scrolled to: a search popup
  // pick, a pasted `/c/<id>` address, Back, and Forward all arrive this way.
  // Every selection reveals, because a row the reader can already see costs
  // nothing: an expanded group stays expanded, and `block: 'nearest'` scrolls
  // only a row that is actually out of view.
  const currentSessionId = useSessions(state => state.current)
  useEffect(() => {
    if (currentSessionId === undefined) return
    setRevealSessionId(currentSessionId)
  }, [currentSessionId])

  // Rename dialog (browser-owned so it outlives row unmounts during collapse).
  const [renameTarget, setRenameTarget] = useState<{ workspaceId: WorkspaceId; currentTitle: string } | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const renameTrimmed = renameDraft.trim()
  const renameDuplicate = renameTarget !== null && renameTrimmed !== '' && renameTrimmed !== renameTarget.currentTitle
    && workspaces.some(w => w.title === renameTrimmed)
  const renameBlocked = renaming || renameTrimmed === ''
    || renameTarget === null || renameTrimmed === renameTarget.currentTitle || renameDuplicate
  const closeRename = () => {
    if (renaming) return
    setRenameTarget(null)
    setRenameError(null)
  }
  const confirmRename = () => {
    if (renameBlocked) return
    setRenaming(true)
    setRenameError(null)
    renameWorkspace(renameTarget.workspaceId, renameTrimmed).then(() => {
      setRenaming(false)
      setRenameTarget(null)
    }).catch((reason: unknown) => {
      setRenaming(false)
      setRenameError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  // Send a copy and Transfer dialog (same browser-owned pattern as workspace rename).
  const [sendTarget, setSendTarget] = useState<{ workspaceId: WorkspaceId; title: string; kind: OfferKind } | null>(null)
  const [sendDraft, setSendDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendFailure, setSendFailure] = useState<Exclude<SendCopyOutcome, 'sent'> | null>(null)
  const [sendPicked, setSendPicked] = useState<ReadonlySet<SessionId>>(new Set())
  const sessionsById = useSessions(state => state.byId)
  // The chats the dialog offers to carry as transcripts, in the Workspace's order.
  const sendChats = useMemo(() => {
    const workspace = sendTarget === null ? undefined : workspaces.find(candidate => candidate.workspaceId === sendTarget.workspaceId)
    return (workspace?.sessionIds ?? []).flatMap((id) => {
      const summary = sessionsById[id]
      return summary === undefined || summary.origin === 'subagent' || summary.blank ? [] : [{ id, title: summary.displayTitle }]
    })
  }, [sendTarget, workspaces, sessionsById])
  const sendTrimmed = sendDraft.trim()
  const sendBlocked = sending || sendTarget === null || sendTrimmed === ''
  const openOffer = (kind: OfferKind) => (workspaceId: WorkspaceId, title: string) => {
    setSendTarget({ workspaceId, title, kind })
    setSendDraft('')
    setSendPicked(new Set())
    setSendFailure(null)
  }
  const closeSendCopy = () => {
    if (sending) return
    setSendTarget(null)
    setSendFailure(null)
  }
  const confirmSendCopy = () => {
    if (sendBlocked) return
    setSending(true)
    setSendFailure(null)
    const send = sendTarget.kind === 'copy' ? sendCopy : transfer
    void send(sendTarget.workspaceId, sendTrimmed, sendChats.flatMap(chat => sendPicked.has(chat.id) ? [chat.id] : [])).then((outcome) => {
      setSending(false)
      if (outcome === 'sent') setSendTarget(null)
      else setSendFailure(outcome)
    })
  }

  // Work together dialog; it opens with the project already read, then reads and changes it itself while it shows.
  const [togetherTarget, setTogetherTarget] = useState<
    { target: TogetherTarget; title: string; initial: TogetherProject | null | TogetherFailure } | null
  >(null)
  // The project each Work together target was last read as, so its dialog opens with its final rows at once.
  const [knownProjects, setKnownProjects] = useState<ReadonlyMap<string, TogetherProject | null>>(new Map())
  const remember = (key: string, project: TogetherProject | null): void => {
    setKnownProjects(known => new Map([...known, [key, project]]))
  }
  // The target whose first read runs, so a second press while it runs opens one dialog.
  const opening = useRef<string | undefined>(undefined)
  const openTogether = (target: TogetherTarget, title: string): void => {
    const key = togetherKey(target)
    const known = knownProjects.get(key)
    if (known !== undefined) {
      setTogetherTarget({ target, title, initial: known })
      return
    }
    if (opening.current === key) return
    opening.current = key
    void together.load(target).then((answer) => {
      opening.current = undefined
      if (typeof answer !== 'string') remember(key, answer)
      setTogetherTarget({ target, title, initial: answer })
    })
  }
  // Shared Workspaces are read ahead, for their dialogs and for the Transfer their owner may hand to a member.
  const sharedWorkspaceIds = useMemo(
    () => workspaces.filter(workspace => workspace.shared).map(workspace => workspace.workspaceId),
    [workspaces],
  )
  useEffect(() => {
    if (!canSendCopy() || sharedWorkspaceIds.length === 0) return
    let cancelled = false
    void Promise.all(sharedWorkspaceIds.map(async (workspaceId) => {
      const key = togetherKey({ kind: 'workspace', workspaceId })
      const answer = await together.load({ kind: 'workspace', workspaceId })
      return typeof answer === 'string' ? undefined : [key, answer] as const
    })).then((entries) => {
      if (cancelled) return
      const valid = entries.filter((entry): entry is readonly [string, TogetherProject | null] => entry !== undefined)
      if (valid.length === 0) return
      setKnownProjects(known => new Map([...known, ...valid]))
    })
    return () => { cancelled = true }
  }, [sharedWorkspaceIds.join('\n')])
  const handOverable = useMemo(() => new Set(sharedWorkspaceIds.filter((workspaceId) => {
    const known = knownProjects.get(togetherKey({ kind: 'workspace', workspaceId }))
    return known !== undefined && known !== null && known.role === 'owner' && known.members.length > 1
  })), [sharedWorkspaceIds, knownProjects])
  /** The reader's own chats in a Workspace that sharing it may share as well: listed, not archived, not in the Trash. */
  const privateChatsOf = (target: TogetherTarget): readonly ChecklistChat[] => {
    if (target.kind !== 'workspace') return []
    const workspace = workspaces.find(entry => entry.workspaceId === target.workspaceId)
    return (workspace?.sessionIds ?? []).flatMap((sessionId) => {
      const summary = sessionsById[sessionId]
      return summary !== undefined && summary.shared !== true && !summary.blank && summary.origin !== 'subagent'
        && !allArchivedSessionIds.includes(sessionId) && !trashHidden.has(sessionId)
        ? [{ id: sessionId, title: summary.displayTitle }]
        : []
    })
  }

  // The Transfer dialog of a shared Workspace, which offers it to one of its other members.
  const [handOverTarget, setHandOverTarget] = useState<
    { workspaceId: WorkspaceId; title: string; members: readonly { userId: string; name: string }[] } | null
  >(null)
  const [handOverMember, setHandOverMember] = useState('')
  const [handingOver, setHandingOver] = useState(false)
  const [handOverFailure, setHandOverFailure] = useState<TogetherFailure | null>(null)
  const openHandOver = (workspaceId: WorkspaceId, title: string): void => {
    const known = knownProjects.get(togetherKey({ kind: 'workspace', workspaceId }))
    /* v8 ignore next -- narrowing guard: Transfer is offered on a shared Workspace only once its project was read. */
    if (known === undefined || known === null) return
    const members = known.members
      .filter(member => member.userId !== known.self)
      .map(member => ({ userId: member.userId, name: member.name }))
    setHandOverTarget({ workspaceId, title, members })
    setHandOverMember(members[0]?.userId ?? '')
    setHandOverFailure(null)
  }
  const closeHandOver = () => {
    if (handingOver) return
    setHandOverTarget(null)
    setHandOverFailure(null)
  }
  const confirmHandOver = () => {
    if (handingOver || handOverTarget === null || handOverMember === '') return
    setHandingOver(true)
    setHandOverFailure(null)
    void together.handOver(handOverTarget.workspaceId, handOverMember).then((outcome) => {
      setHandingOver(false)
      if (outcome === 'sent') setHandOverTarget(null)
      else setHandOverFailure(outcome)
    })
  }

  // Session rename dialog (same browser-owned pattern as workspace rename;
  // sessions have no client-side name-conflict rule — the host normalizes).
  // Unlike workspace rename, an unchanged title is NOT blocked: confirming
  // the current automatic title is the gesture that pins it.
  const [sessionRenameTarget, setSessionRenameTarget] = useState<{ sessionId: SessionNode['id']; currentTitle: string } | null>(null)
  const [sessionRenameDraft, setSessionRenameDraft] = useState('')
  const [sessionRenaming, setSessionRenaming] = useState(false)
  const [sessionRenameError, setSessionRenameError] = useState<string | null>(null)
  const sessionRenameTrimmed = sessionRenameDraft.trim()
  const sessionRenameBlocked = sessionRenaming || sessionRenameTrimmed === '' || sessionRenameTarget === null
  const closeSessionRename = () => {
    if (sessionRenaming) return
    setSessionRenameTarget(null)
    setSessionRenameError(null)
  }
  const confirmSessionRename = () => {
    if (sessionRenameBlocked) return
    setSessionRenaming(true)
    setSessionRenameError(null)
    renameSession(sessionRenameTarget.sessionId, sessionRenameTrimmed).then(() => {
      setSessionRenaming(false)
      setSessionRenameTarget(null)
    }).catch((reason: unknown) => {
      setSessionRenaming(false)
      setSessionRenameError(reason instanceof Error ? reason.message : String(reason))
    })
  }
  const onSessionRename = (sessionId: SessionNode['id'], currentTitle: string) => {
    setSessionRenameTarget({ sessionId, currentTitle })
    setSessionRenameDraft(currentTitle)
    setSessionRenameError(null)
  }

  // Delete is permanent, so the menu action only opens the confirmation dialog;
  // the dialog stays open, pending, until the Host has erased the Session.
  const [sessionDeleteTarget, setSessionDeleteTarget] = useState<{ sessionId: SessionId; title: string } | null>(null)
  const [sessionDeleting, setSessionDeleting] = useState(false)
  // A Session whose app is published stays until the app is unpublished; the dialog that says so names the addresses,
  // views the app and unpublishes it, then asks again to delete the Session.
  const [sessionDeleteBlocked, setSessionDeleteBlocked] = useState<
    { sessionId: SessionId; title: string; apps: readonly string[] } | null
  >(null)
  const [unpublishing, setUnpublishing] = useState(false)
  // Move to Trash asks first, for a Session or a whole Workspace.
  const [trashTarget, setTrashTarget] = useState<
    { kind: 'session'; sessionId: SessionId; title: string }
    | { kind: 'workspace'; workspaceId: WorkspaceId; title: string }
    | null
  >(null)

  // The conversation band's options control, outside this region, asks for
  // the rename, delete and Share chat dialogs rather than growing its own. The request is
  // cleared as it is taken up, so a remount does not reopen a stale dialog.
  const sessionDialogRequest = useSessionDialogRequest(value => value)
  useEffect(() => {
    if (sessionDialogRequest === null) return
    const { sessionId } = sessionDialogRequest
    // A chat without a title is named as its row names it, never by the id the requester falls back to.
    const summary = sessionsById[sessionId]
    const title = summary !== undefined && (summary.blank || summary.title === undefined) ? t('session.new') : sessionDialogRequest.title
    if (sessionDialogRequest.dialog === 'rename') onSessionRename(sessionId, title)
    else if (sessionDialogRequest.dialog === 'share') openTogether({ kind: 'chat', sessionId, title }, title)
    // Delete asks to move a Session to the Trash; a Session already there asks to be deleted for good.
    else if (trashedSessions.some(entry => entry.sessionId === sessionId)) setSessionDeleteTarget({ sessionId, title })
    else setTrashTarget({ kind: 'session', sessionId, title })
    clearSessionDialogRequest()
  }, [sessionDialogRequest, clearSessionDialogRequest])

  // The sidebar's New Session link asks which Workspace the chat starts in.
  // The offered list is the one the request captured, held while the dialog shows.
  const [workspaceChoices, setWorkspaceChoices] = useState<readonly SessionMoveTarget[] | null>(null)
  // The shared project's Workspace picked in the choice above, asking next whether the chat is shared or private, and
  // the Workspaces that choice offered.
  const [chosenShared, setChosenShared] = useState<{ target: NewChatTarget; choices: readonly SessionMoveTarget[] } | null>(null)
  const workspaceChoiceRequest = useWorkspaceChoiceRequest(value => value)
  useEffect(() => {
    if (workspaceChoiceRequest === null) return
    setWorkspaceChoices(workspaceChoiceRequest)
    clearWorkspaceChoiceRequest()
  }, [workspaceChoiceRequest, clearWorkspaceChoiceRequest])

  // Failures are console diagnostics, the same posture as archive.
  function moveSessionToTrash(sessionId: SessionId, title: string): void {
    trashSession(sessionId).then((apps) => {
      if (apps !== undefined) setSessionDeleteBlocked({ sessionId, title, apps })
    }).catch((reason: unknown) => {
      console.warn('moving the session to the Trash was rejected:', reason)
    })
  }
  // Failures are console diagnostics, the same posture as archive.
  const confirmTrash = () => {
    if (trashTarget === null) return
    if (trashTarget.kind === 'session') {
      moveSessionToTrash(trashTarget.sessionId, trashTarget.title)
    } else {
      trashWorkspace(trashTarget.workspaceId).catch((reason: unknown) => {
        console.warn('moving the workspace to the Trash was rejected:', reason)
      })
    }
    setTrashTarget(null)
  }
  const closeSessionDelete = () => {
    if (sessionDeleting) return
    setSessionDeleteTarget(null)
  }
  // Failures are console diagnostics, the same posture as archive.
  const confirmSessionDelete = () => {
    if (sessionDeleting || sessionDeleteTarget === null) return
    setSessionDeleting(true)
    const { sessionId, title } = sessionDeleteTarget
    deleteSession(sessionId).then((apps) => {
      if (apps !== undefined) setSessionDeleteBlocked({ sessionId, title, apps })
    }).catch((reason: unknown) => {
      console.warn('session delete rejected:', reason)
    }).finally(() => {
      setSessionDeleting(false)
      setSessionDeleteTarget(null)
    })
  }
  const closeSessionDeleteBlocked = () => {
    if (unpublishing) return
    setSessionDeleteBlocked(null)
  }
  // Failures are console diagnostics, the same posture as delete; the dialog stays open to try again.
  const unpublishBlockedApps = () => {
    if (unpublishing || sessionDeleteBlocked === null) return
    const { sessionId, title } = sessionDeleteBlocked
    setUnpublishing(true)
    hostFetch(new URL('api/app-preview/unpublish-session', document.baseURI), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }).then((response) => {
      if (!response.ok) throw new Error(`unpublish answered ${response.status}`)
      setSessionDeleteBlocked(null)
      if (trashedSessions.some(entry => entry.sessionId === sessionId)) setSessionDeleteTarget({ sessionId, title })
      else moveSessionToTrash(sessionId, title)
    }).catch((reason: unknown) => {
      console.warn('unpublish rejected:', reason)
    }).finally(() => {
      setUnpublishing(false)
    })
  }
  const hidden = useMemo(
    () => (showAutomations ? new Set<SessionId>() : managedSessionIds(workspaces)),
    [showAutomations, workspaces],
  )
  const archivedSection = showArchived
    ? (
      <ArchivedSection
        useSessions={useSessions}
        useSessionPendingInteraction={useSessionPendingInteraction}
        archivedSessionIds={archivedSessionIds}
        orderBy={orderBy}
        hidden={hidden}
        expanded={groupExpansion[ARCHIVED_KEY] === true}
        onToggle={() => { actions.setGroupExpanded(ARCHIVED_KEY, groupExpansion[ARCHIVED_KEY] !== true) }}
        open={open}
        revealSessionId={revealSessionId}
        onSessionRevealed={acknowledgeSessionReveal}
        t={t}
      />
    )
    : null
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false)
  const [emptyingTrash, setEmptyingTrash] = useState(false)
  // Failures are console diagnostics; what could not be deleted stays in the Trash.
  const confirmEmptyTrash = () => {
    if (emptyingTrash) return
    setEmptyingTrash(true)
    emptyTrash().catch((reason: unknown) => {
      console.warn('emptying the Trash was rejected:', reason)
    }).finally(() => {
      setEmptyingTrash(false)
      setEmptyTrashOpen(false)
    })
  }
  const trashSection = showTrash
    ? (
      <TrashSection
        useSessions={useSessions}
        useSessionPendingInteraction={useSessionPendingInteraction}
        trashedSessions={trashedSessions}
        trashedWorkspaces={trashedWorkspaces}
        hidden={hidden}
        expanded={groupExpansion[TRASH_KEY] === true}
        onToggle={() => { actions.setGroupExpanded(TRASH_KEY, groupExpansion[TRASH_KEY] !== true) }}
        open={open}
        revealSessionId={revealSessionId}
        onSessionRevealed={acknowledgeSessionReveal}
        onRestoreWorkspace={(workspaceId) => {
          restoreWorkspace(workspaceId).catch((reason: unknown) => {
            console.warn('restoring the workspace was rejected:', reason)
          })
        }}
        onDeleteWorkspace={(workspaceId, title) => {
          setDeleteTarget({ workspaceId, title })
          setDeleteError(null)
        }}
        onEmpty={() => { setEmptyTrashOpen(true) }}
        t={t}
      />
    )
    : null
  const trailingSections = archivedSection === null && trashSection === null
    ? null
    : <>{trashSection}{archivedSection}</>

  // Delete dialog is separate from the row so a successful removal can
  // unmount that row without tearing down the in-flight confirmation state.
  const [deleteTarget, setDeleteTarget] = useState<{ workspaceId: WorkspaceId; title: string } | null>(null)
  // Repositories whose Git question the reader already answered in this window; asked again only after a reload.
  const [gitAnswered, setGitAnswered] = useState<ReadonlySet<WorkspaceId>>(() => new Set())
  // The repository whose Git install the reader started; the dialog follows its status until the install ends.
  const [gitInstalling, setGitInstalling] = useState<WorkspaceId | undefined>(undefined)
  const gitNeeded = workspaces.find(item => item.files?.state === 'git-needed' && !gitAnswered.has(item.workspaceId))
  const installed = gitInstalling === undefined ? undefined : workspaces.find(item => item.workspaceId === gitInstalling)
  const installFailed = installed?.files?.state === 'failed' && installed.files.reason === 'git-install'
  // Until the Host reports `installing`, the repository still reads `git-needed`; both mean the install runs.
  const installRunning = installed !== undefined
    && (installed.files?.state === 'installing' || installed.files?.state === 'git-needed')
  const gitDialog: 'ask' | 'installing' | 'failed' | undefined = installRunning
    ? 'installing'
    : installFailed ? 'failed' : gitInstalling === undefined && gitNeeded !== undefined ? 'ask' : undefined
  useEffect(() => {
    // A finished install closes the dialog: the repository moved on to syncing, or left the list.
    if (gitInstalling !== undefined && !installRunning && !installFailed) setGitInstalling(undefined)
  }, [gitInstalling, installRunning, installFailed])
  const startGitInstall = (workspaceId: WorkspaceId): void => {
    // One install serves every repository waiting for Git, so none of them asks again.
    const waiting = workspaces.filter(item => item.files?.state === 'git-needed').map(item => item.workspaceId)
    setGitAnswered(previous => new Set([...previous, ...waiting, workspaceId]))
    setGitInstalling(workspaceId)
    getWorkspaceFiles(workspaceId)
  }
  // The Workspace whose two-version files the reader compares, and what the Host listed for it.
  const [compareTarget, setCompareTarget] = useState<{ workspaceId: WorkspaceId; title: string } | null>(null)
  const [conflicts, setConflicts] = useState<readonly WorkspaceConflictView[] | null>(null)
  const loadConflicts = (workspaceId: WorkspaceId): void => {
    listConflicts(workspaceId).then(setConflicts, () => { setConflicts([]) })
  }
  const openCompare = (workspaceId: WorkspaceId, title: string): void => {
    setCompareTarget({ workspaceId, title })
    setConflicts(null)
    loadConflicts(workspaceId)
  }
  const diffLabels = {
    copy: t('compare.copy'),
    copied: t('compare.copied'),
    collapseAria: t('compare.collapse'),
    expandAria: (hidden: number) => t('compare.expand', { n: hidden }),
    collapse: t('compare.collapse'),
    expand: (hidden: number) => t('compare.expand', { n: hidden }),
    files: (count: number) => t('compare.files', { n: count }),
  }
  const closeCompare = (): void => {
    setCompareTarget(null)
    setConflicts(null)
  }
  const keepVersion = (copy: string, keep: 'this' | 'other'): void => {
    if (compareTarget === null) return
    const { workspaceId } = compareTarget
    resolveConflict(workspaceId, copy, keep).then(() => { loadConflicts(workspaceId) }, () => { loadConflicts(workspaceId) })
  }
  useEffect(() => {
    // The last resolved file closes the comparison.
    if (compareTarget !== null && conflicts !== null && conflicts.length === 0) closeCompare()
  }, [compareTarget, conflicts])
  const declineGit = (): void => {
    const waiting = workspaces.filter(item => item.files?.state === 'git-needed').map(item => item.workspaceId)
    setGitAnswered(previous => new Set([...previous, ...waiting]))
  }
  const [deleting, setDeleting] = useState(false)
  const [deleteCommittedId, setDeleteCommittedId] = useState<WorkspaceId | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  useEffect(() => {
    if (deleteCommittedId === null
      || allWorkspaces.some(workspace => workspace.workspaceId === deleteCommittedId)) return
    setDeleting(false)
    setDeleteCommittedId(null)
    setDeleteTarget(null)
  }, [deleteCommittedId, allWorkspaces])
  const closeDelete = () => {
    if (deleting) return
    setDeleteTarget(null)
    setDeleteError(null)
  }
  const confirmDelete = () => {
    if (deleting || deleteTarget === null) return
    setDeleting(true)
    setDeleteCommittedId(null)
    setDeleteError(null)
    deleteWorkspace(deleteTarget.workspaceId).then(() => {
      // Keep the confirmation pending until this component has rendered the
      // committed list projection without the deleted id. Closing earlier
      // exposes one stale React frame to the next Create Workspace gesture.
      setDeleteCommittedId(deleteTarget.workspaceId)
    }).catch((reason: unknown) => {
      setDeleting(false)
      setDeleteError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  return (
    <div className={clsx(css.root, !wide && css.rail)}>
      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div className={css.listArea}>
        {wide && (groupBy === 'status'
          ? (
            <StatusList
              useSessions={useSessions} useSessionPendingInteraction={useSessionPendingInteraction}
              open={open}
              archivedSessionIds={unlistedSessionIds}
              hidden={hidden}
              archivedSection={trailingSections}
              groupExpansion={groupExpansion}
              setGroupExpanded={actions.setGroupExpanded}
              revealSessionId={revealSessionId}
              onSessionRevealed={acknowledgeSessionReveal}
              t={t}
            />
          )
          : (
            <SessionTree
              useSessions={useSessions}
              publishGroupOrder={publishGroupOrder}
              useSessionPendingInteraction={useSessionPendingInteraction}
              workspaces={workspaces}
              workspaceReady={workspacePhase === 'ready' && workspaceStreamState !== 'loading'}
              groupExpansion={groupExpansion}
              setGroupExpanded={actions.setGroupExpanded}
              sessionOrderByAccount={sessionOrderByAccount}
              sessionUpdatedAtByAccount={sessionUpdatedAtByAccount}
              syncSessionOrderAccounts={actions.syncSessionOrderAccounts}
              setSessionOrder={actions.setSessionOrder}
              archivedSessionIds={unlistedSessionIds}
              hideManaged={!showAutomations}
              archivedSection={trailingSections}
              startSession={startSession}
              startPrivateSession={startPrivateSession}
              newSessionHref={newSessionHref}
              open={open}
              insertWorkspaceBefore={insertWorkspaceBefore}
              insertSessionBefore={insertSessionBefore}
              orderBy={orderBy}
              revealSessionId={revealSessionId}
              onSessionRevealed={acknowledgeSessionReveal}
              t={t}
              onRenameRequest={(workspaceId, currentTitle) => {
                setRenameTarget({ workspaceId, currentTitle })
                setRenameDraft(currentTitle)
                setRenameError(null)
              }}
              onDeleteRequest={(workspaceId, title) => { setTrashTarget({ kind: 'workspace', workspaceId, title }) }}
              onBindRequest={bindWorkspace}
              onSendCopyRequest={canSendCopy() ? openOffer('copy') : undefined}
              onTransferRequest={canSendCopy()
                ? (workspaceId, title) => { if (handOverable.has(workspaceId)) openHandOver(workspaceId, title); else openOffer('transfer')(workspaceId, title) }
                : undefined}
              handOverable={handOverable}
              onTogetherRequest={canSendCopy() ? (workspaceId, title) => { openTogether({ kind: 'workspace', workspaceId }, title) } : undefined}
              onInstallGitRequest={startGitInstall}
              onCompareRequest={openCompare}
            />
          ))}
      </div>

      <Modal
        open={workspaceChoices !== null}
        onClose={() => { setWorkspaceChoices(null) }}
        closeLabel={t('close')}
        title={t('newSession.chooseWorkspace')}
      >
        <div className={css.workspaceChoices}>
          {(workspaceChoices ?? []).map(choice => (
            <WorkspaceChoiceLink
              key={choice.workspaceId}
              title={choice.title}
              newSessionHref={newSessionHref}
              onStart={() => {
                setWorkspaceChoices(null)
                // A shared project's Workspace first asks whether the chat is shared or private.
                if (workspaces.some(workspace => workspace.workspaceId === choice.workspaceId && workspace.shared)) {
                  setChosenShared({ target: choice, choices: workspaceChoices ?? [] })
                } else startSession(choice.workspaceId)
              }}
            />
          ))}
        </div>
      </Modal>
      <NewChatChoice
        target={chosenShared?.target ?? null}
        onClose={() => { setChosenShared(null) }}
        onDismiss={() => {
          // Dismissed without a pick: back to the Workspaces it came from.
          setWorkspaceChoices(chosenShared?.choices ?? null)
          setChosenShared(null)
        }}
        startSession={startSession}
        startPrivateSession={startPrivateSession}
        t={t}
      />

      <Modal
        open={renameTarget !== null}
        onClose={closeRename}
        closeLabel={t('close')}
        title={t('rename.workspace.title')}
        footer={(
          <>
            <Button variant="outline" onClick={closeRename}>{t('cancel')}</Button>
            <Button variant="primary" disabled={!renaming && renameBlocked} aria-busy={renaming || undefined} onClick={confirmRename}>{t('rename')}</Button>
          </>
        )}
      >
        <input
          className={css.renameInput}
          value={renameDraft}
          aria-label={t('field.workspaceName')}
          autoFocus
          disabled={renaming}
          onFocus={(e) => { e.target.select() }}
          onChange={(e) => { setRenameDraft(e.target.value); setRenameError(null) }}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !composingRef.current) {
              e.preventDefault()
              confirmRename()
            }
          }}
        />
        {renameDuplicate && (
          <div className={css.renameError} role="alert">{t('conflict.named', { name: renameTrimmed })}</div>
        )}
        {renameError !== null && <div className={css.renameError} role="alert">{renameError}</div>}
      </Modal>

      {togetherTarget !== null && (
        <TogetherDialog
          target={togetherTarget.target}
          title={togetherTarget.title}
          initial={togetherTarget.initial}
          privateChats={privateChatsOf(togetherTarget.target)}
          together={together}
          t={t}
          onProject={(project) => { remember(togetherKey(togetherTarget.target), project) }}
          onClose={() => { setTogetherTarget(null) }}
        />
      )}

      <Modal
        open={handOverTarget !== null}
        onClose={closeHandOver}
        closeLabel={t('close')}
        title={t('transfer.title')}
        {...handOverTarget === null ? {} : {
          description: t('transfer.memberDesc', {
            name: handOverTarget.title,
            member: handOverTarget.members.find(member => member.userId === handOverMember)?.name ?? '',
          }),
        }}
        footer={(
          <>
            <Button variant="outline" onClick={closeHandOver}>{t('cancel')}</Button>
            <Button variant="primary" disabled={!handingOver && handOverMember === ''} aria-busy={handingOver || undefined} onClick={confirmHandOver}>
              {t('transfer.send')}
            </Button>
          </>
        )}
      >
        <SettingsSelect
          items={(handOverTarget?.members ?? []).map(member => ({ id: member.userId, label: member.name }))}
          selectedId={handOverMember}
          onSelect={setHandOverMember}
          disabled={handingOver}
        />
        <Modal
          open={handOverFailure !== null}
          onClose={() => { setHandOverFailure(null) }}
          closeLabel={t('close')}
          title={t('transfer.title')}
          {...handOverFailure === null ? {} : { description: t(HAND_OVER_FAILURE_KEYS[handOverFailure]) }}
          footer={<Button variant="outline" onClick={() => { setHandOverFailure(null) }}>{t('close')}</Button>}
        />
      </Modal>

      <Modal
        open={sendTarget !== null}
        onClose={closeSendCopy}
        closeLabel={t('close')}
        title={t(OFFER_KEYS[sendTarget?.kind ?? 'copy'].title)}
        {...sendTarget === null ? {} : { description: t(OFFER_KEYS[sendTarget.kind].desc, { name: sendTarget.title }) }}
        footer={(
          <>
            <Button variant="outline" onClick={closeSendCopy}>{t('cancel')}</Button>
            <Button variant="primary" disabled={!sending && sendBlocked} aria-busy={sending || undefined} onClick={confirmSendCopy}>{t(OFFER_KEYS[sendTarget?.kind ?? 'copy'].send)}</Button>
          </>
        )}
      >
        <input
          className={css.renameInput}
          type="email"
          value={sendDraft}
          aria-label={t('sendCopy.field')}
          placeholder={t('sendCopy.field')}
          autoFocus
          disabled={sending}
          onChange={(e) => { setSendDraft(e.target.value); setSendFailure(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              confirmSendCopy()
            }
          }}
        />
        <ChatChecklist
          heading={t('sendCopy.chats')}
          chats={sendChats}
          picked={sendPicked}
          disabled={sending}
          onPick={(ids, picked) => { setSendPicked(current => pickChats(current, ids, picked)) }}
        />
        <Modal
          open={sendFailure !== null}
          onClose={() => { setSendFailure(null) }}
          closeLabel={t('close')}
          title={t(OFFER_KEYS[sendTarget?.kind ?? 'copy'].title)}
          {...sendFailure === null ? {} : { description: t(SEND_FAILURE_KEYS[sendTarget?.kind ?? 'copy'][sendFailure]) }}
          footer={<Button variant="outline" onClick={() => { setSendFailure(null) }}>{t('close')}</Button>}
        />
      </Modal>

      <Modal
        open={sessionRenameTarget !== null}
        onClose={closeSessionRename}
        closeLabel={t('close')}
        title={t('rename.session.title')}
        footer={(
          <>
            <Button variant="outline" onClick={closeSessionRename}>{t('cancel')}</Button>
            <Button variant="primary" disabled={!sessionRenaming && sessionRenameBlocked} aria-busy={sessionRenaming || undefined} onClick={confirmSessionRename}>{t('rename')}</Button>
          </>
        )}
      >
        <input
          className={css.renameInput}
          value={sessionRenameDraft}
          aria-label={t('field.sessionName')}
          autoFocus
          disabled={sessionRenaming}
          onFocus={(e) => { e.target.select() }}
          onChange={(e) => { setSessionRenameDraft(e.target.value); setSessionRenameError(null) }}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !composingRef.current) {
              e.preventDefault()
              confirmSessionRename()
            }
          }}
        />
        {sessionRenameError !== null && <div className={css.renameError} role="alert">{sessionRenameError}</div>}
      </Modal>
      <Modal
        open={deleteTarget !== null}
        onClose={closeDelete}
        closeLabel={t('close')}
        title={t('delete.workspace')}
        {...deleteTarget === null
          ? {}
          : { description: t('delete.desc', { name: deleteTarget.title }) }}
        footer={(
          <>
            <Button variant="outline" onClick={closeDelete}>{t('cancel')}</Button>
            <Button
              variant="outline"
              className={css.deleteAction}
              aria-busy={deleting || undefined}
              onClick={confirmDelete}
            >
              {t('delete.workspace')}
            </Button>
          </>
        )}
      >
        {deleting && <div className={css.deleteStatus} role="status">{t('delete.pending')}</div>}
        {deleteError !== null && <div className={css.renameError} role="alert">{deleteError}</div>}
      </Modal>
      <Modal
        open={sessionDeleteTarget !== null}
        onClose={closeSessionDelete}
        closeLabel={t('close')}
        title={t('trash.deleteForever')}
        {...sessionDeleteTarget === null
          ? {}
          : { description: t('deleteSession.desc', { name: sessionDeleteTarget.title }) }}
        footer={(
          <>
            <Button variant="outline" onClick={closeSessionDelete}>{t('cancel')}</Button>
            <Button variant="primary" busy={sessionDeleting} onClick={confirmSessionDelete}>
              {t('trash.deleteForever')}
            </Button>
          </>
        )}
      />

      <Modal
        open={trashTarget !== null}
        onClose={() => { setTrashTarget(null) }}
        closeLabel={t('close')}
        title={t('trash.move')}
        {...trashTarget === null
          ? {}
          : { description: t(trashTarget.kind === 'session' ? 'trash.confirmSession' : 'trash.confirmWorkspace', { name: trashTarget.title }) }}
        footer={(
          <>
            <Button variant="outline" onClick={() => { setTrashTarget(null) }}>{t('cancel')}</Button>
            <Button variant="primary" onClick={confirmTrash}>{t('trash.move')}</Button>
          </>
        )}
      />

      <Modal
        open={emptyTrashOpen}
        onClose={() => { if (!emptyingTrash) setEmptyTrashOpen(false) }}
        closeLabel={t('close')}
        title={t('trash.empty')}
        description={t('trash.empty.desc')}
        footer={(
          <>
            <Button variant="outline" onClick={() => { setEmptyTrashOpen(false) }} disabled={emptyingTrash}>{t('cancel')}</Button>
            <Button variant="primary" busy={emptyingTrash} onClick={confirmEmptyTrash}>
              {t('trash.empty')}
            </Button>
          </>
        )}
      />

      <Modal
        open={sessionDeleteBlocked !== null}
        onClose={closeSessionDeleteBlocked}
        closeLabel={t('close')}
        title={t('deleteSession.published.title')}
        {...sessionDeleteBlocked === null
          ? {}
          : { description: t('deleteSession.published.desc', { name: sessionDeleteBlocked.title, apps: sessionDeleteBlocked.apps.join(', ') }) }}
        footer={(
          <>
            <Button
              variant="outline"
              onClick={() => {
                const app = sessionDeleteBlocked?.apps[0]
                if (app !== undefined) window.open(app, '_blank', 'noopener,noreferrer')
              }}
            >
              {t('deleteSession.published.view')}
            </Button>
            <Button variant="primary" busy={unpublishing} onClick={unpublishBlockedApps}>
              {t('deleteSession.published.unpublish')}
            </Button>
          </>
        )}
      />

      <Modal
        open={compareTarget !== null}
        onClose={closeCompare}
        closeLabel={t('close')}
        title={t('compare.title', { name: compareTarget?.title ?? '' })}
        width="720px"
      >
        {conflicts === null && <Spinner />}
        {conflicts?.map(conflict => (
          <div key={conflict.copy} className={css.conflict}>
            {conflict.thisText !== null && conflict.otherText !== null
              ? (
                <DiffBlock
                  diffs={[{ path: conflict.path, oldText: conflict.thisText, newText: conflict.otherText }]}
                  labels={diffLabels}
                />
              )
              : <div className={css.conflictPath}>{conflict.path}<span>{t('compare.binary')}</span></div>}
            <div className={css.conflictActions}>
              <Button variant="outline" onClick={() => { keepVersion(conflict.copy, 'this') }}>{t('compare.keepThis')}</Button>
              <Button variant="outline" onClick={() => { keepVersion(conflict.copy, 'other') }}>{t('compare.keepOther')}</Button>
            </div>
          </div>
        ))}
      </Modal>

      <Modal
        open={gitDialog !== undefined}
        onClose={() => {
          if (gitDialog === 'ask') declineGit()
          else setGitInstalling(undefined)
        }}
        closeLabel={t('close')}
        title={gitDialog === 'installing'
          ? t('git.installingTitle')
          : gitDialog === 'failed' ? t('git.failedTitle') : t('git.title')}
        {...gitDialog === 'ask' && gitNeeded !== undefined
          ? { description: t('git.body', { name: gitNeeded.title }) }
          : gitDialog === 'failed' ? { description: t('git.failedBody') } : {}}
        {...gitDialog === 'installing' ? {} : {
          footer: (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  if (gitDialog === 'ask') declineGit()
                  else setGitInstalling(undefined)
                }}
              >
                {gitDialog === 'failed' ? t('close') : t('git.later')}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const target = gitDialog === 'failed' ? gitInstalling : gitNeeded?.workspaceId
                  if (target !== undefined) startGitInstall(target)
                }}
              >
                {gitDialog === 'failed' ? t('git.retry') : t('git.install')}
              </Button>
            </>
          ),
        }}
      >
        {gitDialog === 'installing' && (
          <div className={css.gitInstalling} role="status">
            <Spinner />
            <span>{t('git.installingBody')}</span>
          </div>
        )}
      </Modal>
    </div>
  )
}

/**
 * A run of undraggable Session rows, shared by the Archived section and the status buckets.
 * @param props - the rows, the selected Session, the open action, the Session to reveal and its acknowledgement, and the translator.
 * @returns one Session row per node.
 */
function SessionRows({ sessions, expanded, currentId, open, revealSessionId, onSessionRevealed, t }: Pick<
  SessionTreeProps, 'open' | 'revealSessionId' | 'onSessionRevealed' | 't'
> & {
  readonly sessions: readonly SessionNode[]
  /** Whether the overflow control shows every row rather than the first ones. */
  readonly expanded: boolean
  readonly currentId: SessionId | undefined
}): ReactNode {
  return (
    <OverflowRows
      sessions={sessions}
      expanded={expanded}
      render={node => (
        <SessionNodeItem
          key={node.id}
          node={node}
          currentId={currentId}
          onOpen={open}
          onReveal={node.id === revealSessionId
            ? () => { onSessionRevealed(node.id) }
            : undefined}
          t={t}
        />
      )}
    />
  )
}

/**
 * A group's session rows split where the overflow control cuts them: the rows
 * up to the last one shown before "Show all" always render, and the rest fold
 * out below them while the control shows every row. A provisional New Session
 * past the cut stays visible while folded, as `collapsedSessionRows` keeps it.
 * @param props.sessions - the group's sessions in display order.
 * @param props.expanded - whether the control shows every row.
 * @param props.render - one session's row, keyed by its id.
 * @returns the always-shown rows and the folding rest.
 */
function OverflowRows({ sessions, expanded, render }: {
  readonly sessions: readonly SessionNode[]
  readonly expanded: boolean
  readonly render: (node: SessionNode) => ReactNode
}): ReactNode {
  let cut = sessions.length
  let ordinaryCount = 0
  for (const [index, session] of sessions.entries()) {
    if (session.blank) continue
    ordinaryCount += 1
    if (ordinaryCount === COLLAPSED_SESSION_LIMIT) {
      cut = index + 1
      break
    }
  }
  const tail = sessions.slice(cut)
  return (
    <>
      {sessions.slice(0, cut).map(render)}
      {!expanded && tail.filter(session => session.blank).map(render)}
      <GroupFold open={expanded && tail.length > 0}><PagedRows sessions={tail} render={render} /></GroupFold>
    </>
  )
}

/** One Session row's height in pixels, `--dsw-aeven-control-size`. */
const ROW_HEIGHT = 40
/** When the rows out of sight begin to render: after the fold has opened. */
const FIRST_PAGE_MS = 300
const NEXT_PAGE_MS = 50

/**
 * Session rows, of which there can be hundreds. The ones a window can show
 * render at once, so the fold opens without waiting for the rest, which follow
 * a few windows at a time. Until then a box of their height holds their place.
 * @param props.sessions - the rows, in display order.
 * @param props.render - one session's row, keyed by its id.
 * @returns the rendered rows, and the box below them while some are missing.
 */
function PagedRows({ sessions, render }: {
  readonly sessions: readonly SessionNode[]
  readonly render: (node: SessionNode) => ReactNode
}): ReactNode {
  const [page] = useState(() => Math.ceil(window.innerHeight / ROW_HEIGHT))
  const [shown, setShown] = useState(page)
  const missing = Math.max(0, sessions.length - shown)
  useEffect(() => {
    if (missing === 0) return
    const timer = setTimeout(() => { setShown(shown + 2 * page) }, shown === page ? FIRST_PAGE_MS : NEXT_PAGE_MS)
    return () => { clearTimeout(timer) }
  }, [missing, shown, page])
  return (
    <>
      {sessions.slice(0, shown).map(render)}
      {missing > 0 && <div aria-hidden style={{ height: missing * ROW_HEIGHT }} />}
    </>
  )
}

/**
 * The control that reveals the Sessions a group or bucket hides, the last child of its `groupSection`. Expanded,
 * it also renders the fade over the rows that pass under the pinned control.
 * @param props - whether the list is expanded, the toggle, and the translator.
 * @returns the fade, when expanded, and the overflow button with its chevron and label.
 */
function SessionOverflowToggle({ expanded, onToggle, t }: {
  readonly expanded: boolean
  readonly onToggle: () => void
  readonly t: WorkspaceBrowserProps['t']
}): ReactNode {
  return (
    <>
      {expanded && (
        <div className={css.sessionOverflowFadeClip} aria-hidden="true">
          <div className={css.sessionOverflowFadeTrack} />
        </div>
      )}
      <button
        type="button"
        className={css.sessionOverflowButton}
        role="treeitem"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {expanded
          ? <IconLucideListChevronsDownUp className={css.sessionOverflowIcon} />
          : <IconLucideListChevronsUpDown className={css.sessionOverflowIcon} />}
        <span className={css.sessionOverflowLabel}>
          {expanded ? t('sessions.collapse') : t('sessions.expand')}
        </span>
      </button>
    </>
  )
}

/**
 * The navigation band's options foldout: the first control of the Session
 * header's action cluster, immediately right of the fold control, so the Views
 * a Session can show are one press away from the control that folds the
 * browsing column.
 *
 * Rows name the Views the reader is not in, one per registered View: the entry
 * offers "View Trajectory" over the chat and "View Chat" over the ledger, and
 * reads whatever a deployment registers rather than a list of its own names.
 * Each row composes its text from that View's own localized tab label, so the
 * registered owner keeps naming the View.
 *
 * Ahead of the Views it holds the Session's own actions — rename, fork,
 * export, delete, archive, the desktop choice, the move and, for the owner or
 * an admin of a shared project's chat, whether members who join later see its
 * earlier messages — which the sidebar's Session rows do not repeat.
 *
 * The foldout is the shared Menu primitive a Workspace row's options button
 * opens: same card, same dismissal.
 */
import { useEffect, useRef, useState } from 'react'
import {
  Button, IconArchiveOutline20, IconBranchOutline16, IconEditOutline16, IconInspectOutline12, IconLucideArrowDownToLine,
  IconLucideEllipsisVertical, IconLucideFolder, IconLucideHistory, IconLucideLaptopMinimal, IconLucideMessageCircle, IconLucideUsers,
  IconTrashOutline16, Menu,
  Modal, Tooltip, type MenuEntry,
} from '@aeven/client-ui-primitives'
import type { WorkspaceId } from '@aeven/workspace/types'
import type { ReactNode } from 'react'
import type { SessionContinueTarget, SessionDevicePlacement, SessionMoveTarget } from '../contract/slots.ts'
import type { ViewTab } from '../contract/views.ts'
import type { ConversationSessionHeaderProps } from './ConversationSession.tsx'
import { DesktopChooser } from './DesktopChooser.tsx'
import css from './NavigationOptions.module.css'

/**
 * The mark each shipped View's row carries, by registered View id: the
 * trajectory affordance the tool rows already use to jump into the ledger, and
 * the chat bubble the sidebar's Chat row carries. A View another deployment
 * registers keeps its label alone.
 */
const VIEW_MARKS: Readonly<Record<string, ReactNode>> = {
  chat: <IconLucideMessageCircle className={css.rowIcon} />,
  trajectory: <IconInspectOutline12 size={16} className={css.rowIcon} />,
}

/** Menu-id prefix of a move destination row; the rest of the id is the Workspace id. */
const MOVE_PREFIX = 'move:'

/** What the band's options control needs from the Session it belongs to. */
export interface NavigationOptionsProps {
  /** Registered Conversation Views, in ring order. */
  views: readonly ViewTab[]
  /** View on screen now; undefined until the Session has activated one. */
  activeId: string | undefined
  /** Select one registered View. */
  onSelect: (view: string) => void
  /** Open the rename dialog; absent hides the row. */
  onRename: (() => void) | undefined
  /** Fork this Session at its last completed turn and open the child; absent hides the row. */
  onFork: (() => void) | undefined
  /** Download this Session's complete history as a ZIP archive. */
  onExport: () => Promise<void>
  /** Move this Session to the Trash, or, for one already there, open the permanent-delete confirmation; absent hides the row. */
  onDelete: (() => void) | undefined
  /** Whether the Session is in the Trash, so its delete row deletes it for good. */
  deleteForever: boolean
  /** Archive this Session; absent hides the row, as for an archived Session. */
  onArchive: (() => void) | undefined
  /** Workspaces this Session can move into; empty hides the move row. */
  moveTargets: readonly SessionMoveTarget[]
  /** Whether a move cannot start now, such as while a turn runs. */
  moveDisabled: boolean
  /** Move this Session into one Workspace. */
  onMove: (workspaceId: WorkspaceId) => void
  /** The device moves this Host offers for this Session, read when the Session loads and when the chooser opens. */
  devicePlacement: () => Promise<SessionDevicePlacement>
  /** Run this Session's next turns on this computer or on one of the account's desktops. */
  onContinueOn: (target: SessionContinueTarget) => Promise<void>
  /** Whether members who join later see the chat's earlier messages; undefined hides the row. */
  historySetting: () => Promise<boolean | undefined>
  /** Set whether members who join later see the chat's earlier messages. */
  onShareHistory: (shared: boolean) => Promise<void>
  /** Whether the reader may share this chat on its own or manage its sharing; false hides the Share chat row. */
  shareable: () => Promise<boolean>
  /** Open the Share chat dialog. */
  onShare: () => void
  /** The header's locale seat. */
  t: ConversationSessionHeaderProps['t']
}

/**
 * Render the band's options control.
 * @param props - the Session's own actions, the View roster, the View on screen, its selection, and the locale seat.
 * @returns the options anchor with its conditional foldout, or null when no View lies beyond the current one.
 */
export function NavigationOptions({
  views, activeId, onSelect, onRename, onFork, onExport, onDelete, deleteForever, onArchive, moveTargets, moveDisabled,
  onMove, devicePlacement, onContinueOn, historySetting, onShareHistory, shareable, onShare, t,
}: NavigationOptionsProps) {
  const [open, setOpen] = useState(false)
  // Read when the Session loads, which settles whether the menu holds the desktop
  // row, and again when the chooser opens, so its presence and current-desktop
  // marks reflect turns and connections since.
  const [placement, setPlacement] = useState<SessionDevicePlacement>({})
  const readPlacement = useRef(devicePlacement)
  readPlacement.current = devicePlacement
  const refreshPlacement = (): void => {
    void readPlacement.current().then(setPlacement, () => { setPlacement({}) })
  }
  useEffect(refreshPlacement, [])
  // Read like the placement: when the Session loads and when the options open, so another admin's change shows.
  const [history, setHistory] = useState<boolean | undefined>(undefined)
  const readHistory = useRef(historySetting)
  readHistory.current = historySetting
  const refreshHistory = (): void => {
    void readHistory.current().then(setHistory, () => { setHistory(undefined) })
  }
  useEffect(refreshHistory, [])
  // Read like the history setting: sharing the chat moves it, and another admin can change who manages it.
  const [sharing, setSharing] = useState(false)
  const readSharing = useRef(shareable)
  readSharing.current = shareable
  const refreshSharing = (): void => {
    void readSharing.current().then(setSharing, () => { setSharing(false) })
  }
  useEffect(refreshSharing, [])
  const [choosing, setChoosing] = useState(false)
  // A failed action opens a dialog until dismissed; a newer failure replaces the one showing.
  const [failure, setFailure] = useState<string | null>(null)
  const fail = (error: unknown): void => {
    setFailure(error instanceof Error ? error.message : String(error))
  }
  const toggle = (): void => {
    if (!open) {
      refreshHistory()
      refreshSharing()
    }
    setOpen(!open)
  }
  const runExport = (): void => {
    void onExport().catch(fail)
  }
  // The Session's own actions — rename, fork, export, delete, archive — then
  // the desktop choice and the move destinations, followed by the Views the
  // reader is not in.
  const items: MenuEntry[] = [
    ...onRename === undefined ? [] : [{ id: 'rename', label: t('nav.rename'), icon: <IconEditOutline16 /> }],
    ...onFork === undefined ? [] : [{ id: 'fork', label: t('nav.fork'), icon: <IconBranchOutline16 /> }],
    { id: 'export', label: t('nav.export'), icon: <IconLucideArrowDownToLine className={css.rowIcon} /> },
    ...onDelete === undefined
      ? []
      : [{ id: 'delete', label: t(deleteForever ? 'nav.deleteForever' : 'nav.delete'), icon: <IconTrashOutline16 /> }],
    // 20-native glyph in the menu's 18px icon slot (Menu.module.css .itemIcon).
    ...onArchive === undefined
      ? []
      : [{ id: 'archive', label: t('nav.archive'), icon: <IconArchiveOutline20 size={16} /> }],
    ...placement.desktops === undefined
      ? []
      : [{
        id: 'choose-desktop',
        label: t('nav.chooseDesktop'),
        icon: <IconLucideLaptopMinimal className={css.rowIcon} />,
        disabled: moveDisabled,
      }],
    ...sharing
      ? [{ id: 'share-chat', label: t('nav.shareChat'), icon: <IconLucideUsers /> }]
      : [],
    ...history === undefined
      ? []
      : [{ id: 'share-history', label: t('nav.shareHistory'), icon: <IconLucideHistory className={css.rowIcon} /> }],
    ...moveTargets.length === 0
      ? []
      : [{
        id: 'move',
        label: t('nav.move'),
        icon: <IconLucideFolder className={css.rowIcon} />,
        disabled: moveDisabled,
        // The Menu opens a submenu on hover even over a disabled row, so a
        // disabled row carries none.
        ...moveDisabled
          ? {}
          : { submenu: moveTargets.map(target => ({ id: `${MOVE_PREFIX}${target.workspaceId}`, label: target.title })) },
      }],
    ...activeId === undefined
      ? []
      : views
        .filter(view => view.id !== activeId)
        .map(view => ({
          id: view.id,
          label: t('nav.view', { name: view.label }),
          ...VIEW_MARKS[view.id] === undefined ? {} : { icon: VIEW_MARKS[view.id] },
        })),
  ]
  const label = t('nav.options')
  return (
    <>
      <Menu
        open={open}
        onClose={() => { setOpen(false) }}
        items={items}
        selectedIds={history === true ? ['share-history'] : []}
        onSelect={(id) => {
          setOpen(false)
          if (id === 'rename') onRename?.()
          else if (id === 'fork') onFork?.()
          else if (id === 'export') runExport()
          else if (id === 'delete') onDelete?.()
          else if (id === 'archive') onArchive?.()
          else if (id === 'share-chat') onShare()
          else if (id === 'share-history' && history !== undefined) {
            const shared = !history
            void onShareHistory(shared).then(() => { setHistory(shared) }, fail)
          }
          else if (id.startsWith(MOVE_PREFIX)) onMove(id.slice(MOVE_PREFIX.length) as WorkspaceId)
          else if (id === 'choose-desktop') {
            refreshPlacement()
            setChoosing(true)
          }
          // A remaining id is a View: the roster supplies exactly those.
          else onSelect(id)
        }}
        portal
        closeOnPointerLeave
        anchor={(
          <Tooltip label={label} side="bottom" anchor="icon">
            <button
              type="button"
              className={css.optionsButton}
              aria-label={label}
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={toggle}
            >
              <IconLucideEllipsisVertical className={css.optionsIcon} />
            </button>
          </Tooltip>
        )}
      />
      <DesktopChooser
        open={choosing}
        desktops={placement.desktops ?? []}
        onClose={() => { setChoosing(false) }}
        onChoose={(desktop) => {
          setChoosing(false)
          void onContinueOn(desktop.self ? { target: 'here' } : { target: 'desktop', device: desktop.device }).catch(fail)
        }}
        onRelease={() => {
          setChoosing(false)
          void onContinueOn({ target: 'here' }).catch(fail)
        }}
        t={t}
      />
      {failure !== null && (
        <Modal
          open
          onClose={() => { setFailure(null) }}
          closeLabel={t('error.close')}
          title={t('error.actionTitle')}
          description={failure}
          footer={<Button variant="primary" onClick={() => { setFailure(null) }}>{t('error.dismiss')}</Button>}
        />
      )}
    </>
  )
}

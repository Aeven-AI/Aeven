/**
 * The Work together dialog a Workspace's menu opens, and the Share chat dialog a chat's ⋯ menu opens: invite people to
 * the Workspace or the chat by email with a role, see its members and the invitations not answered yet, change a
 * member's role, cancel an invitation, and remove a member or leave after confirming. The members come first, each with
 * its own controls beside it, then the open invitations; the invitation row is the footer, last below them. The dialog
 * opens with the project already read, so it shows its final rows at once, and reads it again while it shows.
 * @module
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconLucideTrash, Input, Modal, PersonSafetyMenu, readerDisplayName, SettingsSelect, Spinner, Tooltip, useSafetyActions } from '@aeven/client-ui-primitives'
import type { SessionId } from '@aeven/session/types'
import { ChatChecklist, pickChats, type ChecklistChat } from './ChatChecklist.tsx'
import type { TogetherFailure, TogetherProject, TogetherRole, TogetherTarget, WorkspaceBrowserProps, WorkTogether } from '../contract/slots.ts'
import css from './WorkspaceBrowser.module.css'

/** A role an invitation or a role change gives. */
type GrantedRole = Exclude<TogetherRole, 'owner'>

/** The roles each role may give, change and remove, as the server allows. */
const MANAGES: Record<TogetherRole, readonly GrantedRole[]> = { owner: ['admin', 'member'], admin: ['admin', 'member'], member: [] }

/** The message the dialog's failure modal shows for each refusal. */
const FAILURE_KEYS = {
  'invalid-email': 'sendCopy.invalidEmail',
  'already-member': 'together.alreadyMember',
  'not-allowed': 'together.notAllowed',
  'limit': 'together.limit',
  'locked': 'sendCopy.locked',
  'busy': 'together.busy',
  'failed': 'together.failed',
} as const satisfies Record<TogetherFailure, string>

const ROLE_KEYS = {
  owner: 'together.role.owner',
  admin: 'together.role.admin',
  member: 'together.role.member',
} as const satisfies Record<TogetherRole, string>

/**
 * The Work together dialog of one Workspace, or the Share chat dialog of one chat.
 * @param props.target - the Workspace or the chat.
 * @param props.title - its title.
 * @param props.initial - the project as read before the dialog opened, or why it could not be read.
 * @param props.privateChats - the reader's own chats in the Workspace, which the first invitation may share as well, each
 *   ticked one by one; none for a chat.
 * @param props.together - the Host actions.
 * @param props.t - namespace-bound translate.
 * @param props.onProject - told each time the dialog learns the project anew.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function TogetherDialog({ target, title, initial, privateChats, together, t, onProject, onClose }: {
  target: TogetherTarget
  title: string
  initial: TogetherProject | null | TogetherFailure
  privateChats: readonly ChecklistChat[]
  together: WorkTogether
  t: WorkspaceBrowserProps['t']
  onProject: (project: TogetherProject | null) => void
  onClose: () => void
}): ReactNode {
  // Null for a Workspace not shared yet, whose reader becomes its owner; `undefined` only when no read succeeded.
  const [project, setProject] = useState<TogetherProject | null | undefined>(typeof initial === 'string' ? undefined : initial)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<GrantedRole>('member')
  const [inviting, setInviting] = useState(false)
  // The addresses whose open invitation the reader sent once more since the dialog opened.
  const [sentAgain, setSentAgain] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<TogetherFailure | null>(typeof initial === 'string' ? initial : null)
  // The reader's chats already in the Workspace that sharing it shares as well, and whether some of them stayed the reader's.
  const [shareEarlier, setShareEarlier] = useState<ReadonlySet<SessionId>>(new Set())
  const [chatsLeft, setChatsLeft] = useState(false)
  // The member a removal or the reader's leaving waits on until it is confirmed.
  const [confirming, setConfirming] = useState<{ readonly userId: string; readonly name: string; readonly self: boolean } | null>(null)
  /** Show the project as last read, and keep it for the next opening. */
  const show = (next: TogetherProject | null): void => {
    setProject(next)
    onProject(next)
  }
  useEffect(() => {
    let live = true
    void together.load(target).then((answer) => {
      if (!live) return
      // A read that fails while the rows already show leaves them; only a dialog with nothing to show says why.
      if (typeof answer !== 'string') show(answer)
      else if (typeof initial === 'string') setProblem(answer)
    })
    return () => { live = false }
    // The target is read once: sharing a chat gives it a new id while the dialog stays on the same project.
  }, [together])

  const safety = useSafetyActions()
  const readerRole: TogetherRole = project?.role ?? 'owner'
  const owner = readerDisplayName()
  const roleItems = (roles: readonly GrantedRole[]) => roles.map(id => ({ id, label: t(ROLE_KEYS[id]) }))

  /** Invite the typed address; it stays in the field when refused. */
  const invite = async (): Promise<void> => {
    if (inviting || email.trim() === '') return
    setInviting(true)
    setProblem(null)
    const sharing = project === null && target.kind === 'workspace' ? privateChats.flatMap(chat => shareEarlier.has(chat.id) ? [chat.id] : []) : []
    const address = email.trim().toLowerCase()
    const invited = project?.invites.some(invite => invite.email === address) === true
    const answer = await together.invite(target, email.trim(), role, project?.projectId)
    if (typeof answer === 'string') {
      setInviting(false)
      setProblem(answer)
      return
    }
    // The Workspace is shared now, so its chats can become its project's.
    const refused = sharing.length === 0 || target.kind !== 'workspace' ? 0 : await together.shareChats(target.workspaceId, sharing)
    setInviting(false)
    show(answer)
    if (invited) setSentAgain(current => new Set([...current, address]))
    setEmail('')
    setChatsLeft(refused > 0)
  }
  /** Run one change to a member, one at a time. */
  const change = async (userId: string, run: (projectId: string) => Promise<TogetherProject | null | TogetherFailure>): Promise<void> => {
    if (busy !== null || project === null || project === undefined) return
    setBusy(userId)
    setProblem(null)
    const answer = await run(project.projectId)
    setBusy(null)
    if (typeof answer === 'string') {
      setProblem(answer)
      return
    }
    show(answer)
    if (answer === null) onClose()
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t(target.kind === 'chat' ? 'together.chatTitle' : 'together.title')}
      closeLabel={t('close')}
      description={t(target.kind === 'chat' ? 'together.chatDesc' : 'together.desc', { name: title })}
      width="440px"
      footer={(
        <form
          className={css.togetherInvite}
          onSubmit={(event) => {
            event.preventDefault()
            void invite()
          }}
        >
          <Input
            className={css.togetherEmail ?? ''}
            type="email"
            value={email}
            placeholder={t('sendCopy.field')}
            aria-label={t('sendCopy.field')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => { setEmail(event.target.value); setProblem(null) }}
          />
          <SettingsSelect
            items={roleItems(MANAGES[readerRole])}
            selectedId={role}
            onSelect={(id) => { setRole(id as GrantedRole) }}
            disabled={MANAGES[readerRole].length === 0}
          />
          <Button type="submit" variant="primary" className={css.togetherAction} busy={inviting}>
            {t('together.invite')}
          </Button>
        </form>
      )}
    >
      {project === null && target.kind === 'workspace' && (
        <ChatChecklist
          heading={t('together.shareChats')}
          chats={privateChats}
          picked={shareEarlier}
          disabled={inviting}
          onPick={(ids, picked) => { setShareEarlier(current => pickChats(current, ids, picked)) }}
        />
      )}
      {/* Not shared yet: the reader, who becomes the owner with the first invitation, is the one person there. */}
      {project === null && owner !== undefined && (
        <ul className={css.togetherPeople}>
          <li className={css.togetherPerson}>
            <span className={css.togetherWho}>
              <span className={css.togetherName}>{owner}</span>
              <span className={css.togetherRole}>{t(ROLE_KEYS.owner)}</span>
            </span>
          </li>
        </ul>
      )}
      {project !== undefined && project !== null && (
        <ul className={css.togetherPeople}>
          {project.members.map((member) => {
            const self = member.userId === project.self
            const managed = !self && member.role !== 'owner' && MANAGES[readerRole].includes(member.role)
            const removable = managed || (self && member.role !== 'owner')
            const removeLabel = self ? t('together.leave') : t('together.remove')
            return (
              <li key={member.userId} className={css.togetherPerson}>
                <span className={css.togetherWho}>
                  <span className={css.togetherName}>{member.name}</span>
                  {!managed && <span className={css.togetherRole}>{t(ROLE_KEYS[member.role])}</span>}
                  {safety?.blocked.has(member.userId) === true && <span className={css.togetherRole}>{safety.labels.blocked}</span>}
                </span>
                {managed && (
                  <SettingsSelect
                    items={roleItems(MANAGES[readerRole])}
                    selectedId={member.role}
                    busy={busy === member.userId}
                    onSelect={(id) => {
                      if (id === member.role) return
                      void change(member.userId, projectId => together.setRole(projectId, member.userId, id as GrantedRole))
                    }}
                  />
                )}
                {removable && (
                  <Tooltip label={removeLabel} side="bottom" anchor="icon">
                    <button
                      type="button"
                      className={css.togetherIcon}
                      aria-label={removeLabel}
                      aria-busy={busy === member.userId || undefined}
                      onClick={() => { setConfirming({ userId: member.userId, name: member.name, self }) }}
                    >
                      {busy === member.userId ? <Spinner /> : <IconLucideTrash />}
                    </button>
                  </Tooltip>
                )}
                {!self && <PersonSafetyMenu person={{ userId: member.userId, name: member.name, projectId: project.projectId }} />}
              </li>
            )
          })}
          {project.invites.map(invite => (
            <li key={invite.offerId} className={css.togetherPerson}>
              <span className={css.togetherWho}>
                <span className={css.togetherName}>{invite.email}</span>
                <span className={css.togetherRole}>{t(sentAgain.has(invite.email) ? 'together.sentAgain' : 'together.invited')}</span>
              </span>
              {MANAGES[readerRole].includes(invite.role) && (
                <Tooltip label={t('together.cancelInvite')} side="bottom" anchor="icon">
                  <button
                    type="button"
                    className={css.togetherIcon}
                    aria-label={t('together.cancelInvite')}
                    aria-busy={busy === invite.offerId || undefined}
                    onClick={() => { void change(invite.offerId, projectId => together.cancelInvite(projectId, invite.offerId)) }}
                  >
                    {busy === invite.offerId ? <Spinner /> : <IconLucideTrash />}
                  </button>
                </Tooltip>
              )}
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={problem !== null}
        onClose={() => { setProblem(null) }}
        closeLabel={t('close')}
        title={t(target.kind === 'chat' ? 'together.chatTitle' : 'together.title')}
        {...problem === null ? {} : { description: t(FAILURE_KEYS[problem]) }}
        footer={<Button variant="outline" onClick={() => { setProblem(null) }}>{t('close')}</Button>}
      />
      <Modal
        open={chatsLeft}
        onClose={() => { setChatsLeft(false) }}
        closeLabel={t('close')}
        title={t('together.title')}
        description={t('together.chatsBusy')}
        footer={<Button variant="outline" onClick={() => { setChatsLeft(false) }}>{t('close')}</Button>}
      />
      <Modal
        open={confirming !== null}
        onClose={() => { setConfirming(null) }}
        closeLabel={t('close')}
        title={confirming === null ? '' : confirming.self ? t('together.leaveTitle', { name: title }) : t('together.removeTitle', { name: confirming.name })}
        {...confirming === null
          ? {}
          : { description: confirming.self ? t('together.leaveDesc') : t('together.removeDesc', { name: confirming.name }) }}
        footer={(
          <>
            <Button variant="outline" onClick={() => { setConfirming(null) }}>{t('cancel')}</Button>
            <Button
              variant="outline"
              className={css.deleteAction}
              onClick={() => {
                if (confirming === null) return
                const { userId } = confirming
                setConfirming(null)
                void change(userId, projectId => together.remove(projectId, userId))
              }}
            >
              {confirming?.self === true ? t('together.leave') : t('together.remove')}
            </Button>
          </>
        )}
      />
    </Modal>
  )
}

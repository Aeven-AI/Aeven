/**
 * The Work together dialog a Workspace's menu opens: invite people to the Workspace by email with a role, see its
 * members, change a member's role, and remove a member. It follows the file bar's Share dialog.
 * @module
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconLucideTrash, Input, Modal, SettingsSelect, Spinner, Tooltip } from '@aeven/client-ui-primitives'
import type { WorkspaceId } from '@aeven/api-workspace-controller/client'
import type { TogetherFailure, TogetherProject, TogetherRole, WorkspaceBrowserProps, WorkTogether } from '../contract/slots.ts'
import css from './WorkspaceBrowser.module.css'

/** A role an invitation or a role change gives. */
type GrantedRole = Exclude<TogetherRole, 'owner'>

/** The roles each role may give, change and remove, as the server allows. */
const MANAGES: Record<TogetherRole, readonly GrantedRole[]> = { owner: ['admin', 'edit', 'view'], admin: ['edit', 'view'], edit: [], view: [] }

/** The line the dialog shows for each refusal. */
const FAILURE_KEYS = {
  'invalid-email': 'sendCopy.invalidEmail',
  'already-member': 'together.alreadyMember',
  'not-allowed': 'together.notAllowed',
  'limit': 'together.limit',
  'locked': 'sendCopy.locked',
  'failed': 'together.failed',
} as const satisfies Record<TogetherFailure, string>

const ROLE_KEYS = {
  owner: 'together.role.owner',
  admin: 'together.role.admin',
  edit: 'together.role.edit',
  view: 'together.role.view',
} as const satisfies Record<TogetherRole, string>

/**
 * The Work together dialog of one Workspace.
 * @param props.workspaceId - the Workspace.
 * @param props.title - its title.
 * @param props.together - the Host actions.
 * @param props.t - namespace-bound translate.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function TogetherDialog({ workspaceId, title, together, t, onClose }: {
  workspaceId: WorkspaceId
  title: string
  together: WorkTogether
  t: WorkspaceBrowserProps['t']
  onClose: () => void
}): ReactNode {
  // `undefined` while the first read runs; null for a Workspace not shared yet, whose reader becomes its owner.
  const [project, setProject] = useState<TogetherProject | null | undefined>(undefined)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<GrantedRole>('edit')
  const [inviting, setInviting] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<TogetherFailure | null>(null)
  useEffect(() => {
    let live = true
    void together.load(workspaceId).then((answer) => {
      if (!live) return
      if (typeof answer === 'string') setProblem(answer)
      else setProject(answer)
    })
    return () => { live = false }
  }, [together, workspaceId])

  const readerRole: TogetherRole = project?.role ?? 'owner'
  const roleItems = (roles: readonly GrantedRole[]) => roles.map(id => ({ id, label: t(ROLE_KEYS[id]) }))

  /** Invite the typed address; it stays in the field when refused. */
  const invite = async (): Promise<void> => {
    if (inviting || email.trim() === '') return
    setInviting(true)
    setProblem(null)
    const answer = await together.invite(workspaceId, email.trim(), role)
    setInviting(false)
    if (typeof answer === 'string') {
      setProblem(answer)
      return
    }
    setProject(answer)
    setEmail('')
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
    setProject(answer)
    if (answer === null) onClose()
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('together.title')}
      closeLabel={t('close')}
      description={t('together.desc', { name: title })}
      width="440px"
    >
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
      {problem !== null && <p className={css.togetherProblem} role="alert">{t(FAILURE_KEYS[problem])}</p>}
      {project === undefined && problem === null && <div className={css.togetherPending}><Spinner /></div>}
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
                      onClick={() => { void change(member.userId, projectId => together.remove(projectId, member.userId)) }}
                    >
                      {busy === member.userId ? <Spinner /> : <IconLucideTrash />}
                    </button>
                  </Tooltip>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}

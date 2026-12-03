/**
 * The dialog the file bar's Share button opens: invite people with an Æven account to a page's site by email, see
 * who is invited, withdraw an invitation, and copy the link invited people open it with.
 * @module
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconLucideCheck, IconLucideLink, IconLucideTrash, Input, Modal, Spinner, Tooltip, writeClipboard } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { siteInvites, type InviteRefusal, type SiteInvites } from './app-preview.ts'
import css from './FilesPane.module.css'

/**
 * The share dialog of one workspace page.
 * @param props.sessionId - the conversation whose workspace holds the page.
 * @param props.path - the page's path.
 * @param props.t - namespace-bound translate.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function ShareDialog({ sessionId, path, t, onClose }: {
  sessionId: string
  path: string
  t: TranslateNS<'sidebarFiles'>
  onClose: () => void
}): ReactNode {
  const [shared, setShared] = useState<SiteInvites | null>(null)
  const [email, setEmail] = useState('')
  const [inviting, setInviting] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [problem, setProblem] = useState<InviteRefusal | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    void siteInvites('invites', sessionId, path).then((answer) => {
      if (!live) return
      if (typeof answer === 'string') setProblem(answer)
      else setShared(answer)
    })
    return () => { live = false }
  }, [path, sessionId])
  useEffect(() => {
    if (!copied) return undefined
    const timer = window.setTimeout(() => { setCopied(false) }, 2000)
    return () => { window.clearTimeout(timer) }
  }, [copied])

  /** Invite the typed address; it stays in the field when refused. */
  const invite = async (): Promise<void> => {
    if (inviting || email.trim() === '') return
    setInviting(true)
    setProblem(null)
    const answer = await siteInvites('invite', sessionId, path, email.trim())
    setInviting(false)
    if (typeof answer === 'string') {
      setProblem(answer)
      return
    }
    setShared(answer)
    setEmail('')
  }
  const uninvite = async (address: string): Promise<void> => {
    if (removing !== null) return
    setRemoving(address)
    setProblem(null)
    const answer = await siteInvites('uninvite', sessionId, path, address)
    setRemoving(null)
    if (typeof answer === 'string') setProblem(answer)
    else setShared(answer)
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('share.title')}
      closeLabel={t('publish.close')}
      description={t('share.description')}
      width="440px"
      footer={(
        <Button
          variant="outline"
          className={css.publishAction}
          icon={copied ? <IconLucideCheck /> : <IconLucideLink />}
          onClick={() => { if (shared !== null) void writeClipboard(shared.link).then(setCopied) }}
        >
          {copied ? t('publish.copied') : t('share.copyLink')}
        </Button>
      )}
    >
      <form
        className={css.shareInvite}
        onSubmit={(event) => {
          event.preventDefault()
          void invite()
        }}
      >
        <Input
          className={css.shareEmail ?? ''}
          type="email"
          value={email}
          placeholder={t('share.email')}
          aria-label={t('share.email')}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => { setEmail(event.target.value); setProblem(null) }}
        />
        <Button type="submit" variant="primary" className={css.publishAction} aria-busy={inviting || undefined}>
          {inviting ? <Spinner /> : t('share.invite')}
        </Button>
      </form>
      {problem !== null && <p className={css.publishProblem} role="alert">{t(`share.error.${problem}`)}</p>}
      {shared === null && problem === null && <div className={css.sharePending}><Spinner /></div>}
      {shared !== null && shared.invites.length > 0 && (
        <ul className={css.sharePeople}>
          {shared.invites.map(invite => (
            <li key={invite.email} className={css.sharePerson}>
              <span className={css.shareWho}>
                <span className={css.shareAddress}>{invite.email}</span>
                <span className={css.shareState}>{invite.member ? t('share.member') : t('share.pending')}</span>
              </span>
              <Tooltip label={t('share.remove')} side="bottom" anchor="icon">
                <button
                  type="button"
                  className={css.publishIcon}
                  aria-label={t('share.remove')}
                  aria-busy={removing === invite.email || undefined}
                  onClick={() => { void uninvite(invite.email) }}
                >
                  {removing === invite.email ? <Spinner /> : <IconLucideTrash />}
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

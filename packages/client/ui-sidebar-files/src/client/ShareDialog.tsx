/**
 * The dialog the file bar's Share button opens: invite people with an Æven account to a file by email, see who is
 * invited, withdraw an invitation, and copy the link invited people open it with. A file is shared through the site
 * of its folder, as a page is.
 * @module
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconLucideCheck, IconLucideLink, IconLucideTrash, Input, Modal, Spinner, Tooltip, writeClipboard } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { siteInvites, type InviteRefusal, type SiteInvites } from './app-preview.ts'
import css from './FilesPane.module.css'

/** The invitations each file's dialog last showed, by conversation and path, so opening it again shows them at once. */
const lastShown = new Map<string, SiteInvites>()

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
  const key = `${sessionId}\0${path}`
  const [shared, setSharedState] = useState<SiteInvites | null>(() => lastShown.get(key) ?? null)
  const [email, setEmail] = useState('')
  const [inviting, setInviting] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [problem, setProblem] = useState<InviteRefusal | null>(null)
  const [copied, setCopied] = useState(false)
  const [copying, setCopying] = useState(false)
  // The first read of the invitations, which a Copy link pressed before it answers waits for.
  const loading = useRef<Promise<SiteInvites | InviteRefusal> | null>(null)
  const setShared = (answer: SiteInvites): void => {
    lastShown.set(key, answer)
    setSharedState(answer)
  }
  useEffect(() => {
    let live = true
    const read = siteInvites('invites', sessionId, path)
    loading.current = read
    void read.then((answer) => {
      if (!live) return
      if (typeof answer === 'string') setProblem(answer)
      else {
        lastShown.set(`${sessionId}\0${path}`, answer)
        setSharedState(answer)
      }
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
  /** Copy the link invited people open the file with, once the Host has named it. */
  const copyLink = async (): Promise<void> => {
    if (copying) return
    let link = shared?.link
    if (link === undefined) {
      setCopying(true)
      const answer = await (loading.current ?? siteInvites('invites', sessionId, path))
      setCopying(false)
      if (typeof answer === 'string') {
        setProblem(answer)
        return
      }
      link = answer.link
    }
    setCopied(await writeClipboard(link))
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
          variant="primary"
          className={css.publishAction}
          icon={copied ? <IconLucideCheck /> : <IconLucideLink />}
          busy={copying}
          onClick={() => { void copyLink() }}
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
        <Button type="submit" variant="outline" className={css.publishAction} busy={inviting}>
          {t('share.invite')}
        </Button>
      </form>
      {problem !== null && <p className={css.publishProblem} role="alert">{t(`share.error.${problem}`)}</p>}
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

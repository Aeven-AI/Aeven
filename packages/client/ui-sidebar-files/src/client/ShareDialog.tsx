/**
 * The dialog the file bar's Share button opens. Where the message share plugin offers {@link ShareLinks}, it is that
 * plugin's file share dialog, which creates a public link to a copy of the file as a message's link is created, with
 * the invitations under it; otherwise it holds the invitations alone. Invitations let people with an Æven account
 * open the file through the site of its folder, as a page is shared; the dialog lists who is invited, withdraws an
 * invitation, and copies the link invited people open it with.
 * @module
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ShareLinks } from '@aeven/client-ui-message-share/client'
import type { SessionId } from '@aeven/session/types'
import { Button, IconLucideCheck, IconLucideLink, IconLucideTrash, Input, Modal, Spinner, Tooltip, writeClipboard } from '@aeven/client-ui-primitives'
import type { TranslateNS } from '@aeven/client-ui-slots'
import { siteInvites, type InviteRefusal, type SiteInvites } from './app-preview.ts'
import css from './FilesPane.module.css'

/** The invitations each file's dialog last showed, by conversation and path, so opening it again shows them at once. */
const lastShown = new Map<string, SiteInvites>()

/** The message share plugin's public links, while it is mounted. */
let shareLinks: ShareLinks | undefined
const shareLinksListeners = new Set<() => void>()

/**
 * Offer, or stop offering, public links in the dialog.
 * @param links - the message share plugin's service, or undefined once it is gone.
 */
export function setShareLinks(links: ShareLinks | undefined): void {
  shareLinks = links
  for (const listener of [...shareLinksListeners]) listener()
}

const subscribeShareLinks = (listener: () => void): (() => void) => {
  shareLinksListeners.add(listener)
  return () => { shareLinksListeners.delete(listener) }
}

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

  const links = useSyncExternalStore(subscribeShareLinks, () => shareLinks)
  const form = (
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
  )
  const people = (
    <>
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
    </>
  )

  // Escape reaches both dialogs' listeners in one keydown; while the error dialog shows, only it closes.
  const close = (): void => { if (problem === null) onClose() }
  const dismiss = (): void => { setProblem(null) }
  const refusal = problem !== null && (
    <Modal
      open
      onClose={dismiss}
      closeLabel={t('publish.close')}
      title={t('publish.failedTitle')}
      description={t(`share.error.${problem}`)}
      footer={<Button variant="primary" onClick={dismiss}>{t('publish.dismiss')}</Button>}
    />
  )

  if (links !== undefined) {
    return (
      <>
        <links.FileShareDialog sessionId={sessionId as SessionId} path={path} onClose={close}>
          <section className={css.shareInvites}>
            <p className={css.shareLead}>{t('share.description')}</p>
            {form}
            {people}
          </section>
        </links.FileShareDialog>
        {refusal}
      </>
    )
  }
  return (
    <>
      <Modal
        open
        onClose={close}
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
        {form}
        {people}
      </Modal>
      {refusal}
    </>
  )
}

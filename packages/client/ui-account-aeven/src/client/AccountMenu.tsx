/**
 * The signed-in reader's avatar and account menu, ported from Aeven's
 * `Navigation` profile menu so both clients present the same one.
 *
 * Aeven positions the panel with tippy; this positions it against the trigger
 * in CSS, which is all a menu anchored to one corner needs.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button, Menu, Modal, PersonSafetyMenu, useDismissOnOutsidePointer, usePopupMotion } from '@aeven/client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type { InstallOffer, InstallOutcome } from '@aeven/client-ui-auth-aeven'
// Type-only: pulls the ui-layout SlotMap merge (the frame's corner seat).
import type {} from '@aeven/client-ui-layout/client'
import { Avatar } from './Avatar.tsx'
import { HELP_CENTER_ICON, INSTALL_ICON, LANGUAGE_ICON, LOGOUT_ICON, NOTIFICATIONS_ICON, SETTINGS_ICON } from './icons.ts'
import { NS } from './locales.ts'
import css from './AccountMenu.module.css'
import '../vendor/aeven-account.css'

/** The signed-in reader, as the menu needs them. */
export interface AccountReader {
  /** Aeven user id. */
  userId: string
  /** Chosen display name, absent until the reader sets one. */
  displayName?: string
  /** Account email address, the avatar initial's source when there is no display name. */
  email?: string
  /** Absolute URL of the uploaded picture, absent until the reader sets one. */
  imageUrl?: string
  /** The help center's origin, absent when this deployment names no help center. */
  helpCenterUrl?: string
}

/** The plan the account is on, as the menu names it. */
export interface AccountType {
  /** Plan id, such as `free` or `pro`. */
  readonly plan: string
  /** The plan's name, absent when the account route did not state one. */
  readonly name?: string
}

/** One selectable language, as the menu's popover lists it. */
export interface AccountLanguage {
  /** Stable locale id the preference is stored under. */
  readonly id: string
  /** The language's own name; it is never translated. */
  readonly label: string
}

/** The locale facts the Language row shows. */
export interface AccountLocale {
  /** Id of the language currently in use. */
  readonly active: string
  /** Every selectable language in display order. */
  readonly locales: readonly AccountLanguage[]
}

/** One notification, as the Notifications dialog lists it. */
export type AccountNotification = AccountOfferNotification | AccountMentionNotification

/** A notification about an offer the reader received or sent. */
export interface AccountOfferNotification {
  /** Stable id the read mark is stored under. */
  readonly id: string
  /** `offer`: someone sent the reader a copy; `accepted` and `declined`: someone answered the reader's copy. */
  readonly kind: 'offer' | 'accepted' | 'declined'
  /** Epoch ms the offer was sent or answered. */
  readonly at: number
  /** Whether the reader has seen it. */
  readonly read: boolean
  /** Name of the other person. */
  readonly from: string
  /** Title of the project. */
  readonly title: string
  /** The offer it is about. */
  readonly offerId: string
  /** `copy`: the offer gives a copy of the project; `transfer`: it gives the project itself. */
  readonly offerKind: 'copy' | 'transfer' | 'invite'
  /** For an invitation, whether it is to a shared workspace or to one chat; null for a copy or a transfer. */
  readonly projectKind: 'workspace' | 'chat' | null
}

/** Another member mentioned the reader in a shared chat. */
export interface AccountMentionNotification {
  /** Stable id the read mark is stored under. */
  readonly id: string
  readonly kind: 'mention'
  /** Epoch ms the message was written. */
  readonly at: number
  /** Whether the reader has seen it. */
  readonly read: boolean
  /** Name of the member who wrote the message. */
  readonly from: string
  /** The chat's title; empty when it had none. */
  readonly title: string
  /** The chat. */
  readonly sessionId: string
}

/** The reader's notifications, newest first. */
export interface AccountNotificationList {
  readonly items: readonly AccountNotification[]
  /** How many of them the reader has not seen. */
  readonly unread: number
}

/** Why accepting or declining an offer did not happen. */
export type AccountNotificationFailure = 'locked' | 'waiting-for-sender' | 'database-limit' | 'failed'

/** The line each notification shows, by what the offer gives and what happened to it. */
const NOTICE_KEYS = {
  copy: { offer: 'notifications.offer', accepted: 'notifications.accepted', declined: 'notifications.declined', waiting: 'notifications.waiting' },
  transfer: {
    offer: 'notifications.transfer.offer',
    accepted: 'notifications.transfer.accepted',
    declined: 'notifications.transfer.declined',
    waiting: 'notifications.transfer.waiting',
  },
  invite: {
    offer: 'notifications.invite.offer',
    accepted: 'notifications.invite.accepted',
    declined: 'notifications.invite.declined',
    waiting: 'notifications.invite.waiting',
  },
  chatInvite: {
    offer: 'notifications.chatInvite.offer',
    accepted: 'notifications.chatInvite.accepted',
    declined: 'notifications.chatInvite.declined',
    waiting: 'notifications.chatInvite.waiting',
  },
} as const satisfies Record<AccountOfferNotification['offerKind'] | 'chatInvite', Record<AccountOfferNotification['kind'] | 'waiting', string>>

/** The lines a notification shows: an invitation to one chat reads apart from one to a workspace. */
function noticeKeys(item: AccountOfferNotification): (typeof NOTICE_KEYS)[keyof typeof NOTICE_KEYS] {
  return NOTICE_KEYS[item.offerKind === 'invite' && item.projectKind === 'chat' ? 'chatInvite' : item.offerKind]
}

/** The operations behind the Notifications row and dialog. */
export interface AccountNotifications {
  /** The list, or undefined when it could not be read. */
  list: () => Promise<AccountNotificationList | undefined>
  /**
   * Mark notifications seen.
   * @param ids - their ids.
   * @returns the list after marking, or undefined when it could not be written.
   */
  markRead: (ids: readonly string[]) => Promise<AccountNotificationList | undefined>
  /**
   * Accept a copy sent to the reader; it lands as a new workspace, opened on the chat the Host started in it.
   * @param offerId - the offer.
   * @returns why it was not accepted, or the chat to open when the Host started one, or the shared project the reader
   * is a member of now.
   */
  accept: (offerId: string) => Promise<
    { readonly failure: AccountNotificationFailure } | { readonly sessionId?: string } | { readonly projectId: string }
  >
  /**
   * Decline a copy sent to the reader.
   * @param offerId - the offer.
   * @returns undefined when it was declined, else why not.
   */
  decline: (offerId: string) => Promise<AccountNotificationFailure | undefined>
  /**
   * Open a chat: the one a mention was written in, or the first chat of an accepted copy.
   * @param sessionId - the chat.
   */
  open: (sessionId: string) => void
  /**
   * Open the shared workspace or chat of an invitation the reader accepted, once it is here.
   * @param projectId - its project.
   * @param title - its title.
   * @param from - who invited the reader.
   */
  joined: (projectId: string, title: string, from: string) => void
  /**
   * Follow changes to the list made elsewhere: an offer to or from the reader, or a change to a shared project the
   * reader belongs to, on any device or by another account.
   * @param listener - called each time the list may have changed.
   * @returns disposer removing the listener.
   */
  follow: (listener: () => void) => () => void
}

/** Registration-side business face for the account menu. */
export interface AccountMenuInjected {
  /** The signed-in reader, or undefined when nobody is. */
  reader: () => AccountReader | undefined
  /**
   * Open the app's settings panel.
   * @param section - the settings section to open, or nothing for its landing page.
   */
  openSettings: (section?: string) => void
  /** The plan the account is on, or undefined when it could not be read. */
  accountType: () => Promise<AccountType | undefined>
  /** Read what the settings panel's Account page draws, as the menu that leads there opens. */
  warmSettings: () => void
  /** End the Aeven session and return the reader to the sign-in screen. */
  signOut: () => void
  hooks: {
    /** The locale catalog and active language, bound by the renderer as `useLocale`. */
    locale: {
      getSnapshot(): AccountLocale
      subscribe(listener: () => void): () => void
    }
  }
  /**
   * Switch the active language.
   * @param id - a selectable locale id.
   */
  setLocale: (id: string) => void
  /**
   * What the Install row would do on this page.
   * @returns the offer, or undefined off a phone and inside the installed app, where the row is absent.
   */
  installOffer: () => InstallOffer | undefined
  /**
   * Install the app to the home screen.
   * @returns the browser dialog's answer, or the platform whose manual steps to show.
   */
  installApp: () => Promise<InstallOutcome>
  /**
   * The operations behind the Notifications row.
   * @returns them, or undefined where this deployment has no notifications, and the row is absent.
   */
  notifications: () => AccountNotifications | undefined
}

/** Full component props. */
export type AccountMenuProps =
  PropsRuntime<'shell.corner'>
  & PropsLocale<typeof NS>
  & InjectFace<AccountMenuInjected>

/**
 * The date format a notification is dated in.
 * @param locale - the active language.
 * @returns the format, the day with its month in words.
 */
function dateFormat(locale: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
}

/**
 * Whether a read of the notifications returned what the menu already shows, so the menu is not drawn again for it.
 * @param shown - the list the menu holds.
 * @param read - the list just read.
 * @returns whether both hold the same values.
 */
function sameList(shown: AccountNotificationList | undefined, read: AccountNotificationList): boolean {
  return shown !== undefined && JSON.stringify(shown) === JSON.stringify(read)
}

/** The plan every account without a subscription is on. */
const FREE_PLAN = 'free'

/** Settings section the account's own page is registered under. */
const ACCOUNT_SECTION = 'account'

/**
 * Render the avatar and, while open, the account menu.
 * @param props - composed slot props.
 * @returns the menu, or null when nobody is signed in.
 */
export function AccountMenu({
  reader, openSettings, accountType, warmSettings, signOut, useLocale, setLocale, installOffer, installApp, notifications, t,
}: AccountMenuProps) {
  const person = reader()
  const signedIn = person !== undefined
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<AccountType | undefined>(undefined)
  const [languageOpen, setLanguageOpen] = useState(false)
  // The platform whose manual install steps are showing, while they are.
  const [installSteps, setInstallSteps] = useState<'ios' | 'android' | undefined>(undefined)
  const notices = notifications()
  const [noticeList, setNoticeList] = useState<AccountNotificationList | undefined>(undefined)
  const [noticesFailed, setNoticesFailed] = useState(false)
  const [noticesOpen, setNoticesOpen] = useState(false)
  // The offer being accepted or declined, and the last answer that did not go through.
  const [answering, setAnswering] = useState<string | undefined>(undefined)
  const [answerFailure, setAnswerFailure] = useState<{ offerId: string; failure: AccountNotificationFailure } | undefined>(undefined)
  const languages = useLocale(state => state.locales)
  const activeLanguage = useLocale(state => state.active)
  const root = useRef<HTMLDivElement | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  const motion = usePopupMotion(open, panel)
  // Where the last press landed. The language card is portaled out of this
  // root, so that press is how the card's own close knows whether the reader
  // left the menu entirely or only the card.
  const pressTarget = useRef<EventTarget | null>(null)
  // While the card is open it owns dismissal: Menu closes it on an outside
  // press and `closeLanguage` below carries that press on to this menu.
  useDismissOnOutsidePointer(root, open && !languageOpen, setOpen)

  /**
   * Read the plan and keep it.
   * @returns a function that drops an answer arriving after unmount.
   */
  const read = useCallback((): (() => void) => {
    let live = true
    void accountType().then((answer) => { if (live) setType(answer) })
    return () => { live = false }
  }, [accountType])

  // Read the plan with the page rather than with the panel: the avatar is
  // resident, so the read has landed by the time a reader opens the menu and
  // the plan line is drawn with the panel instead of a moment after it. The
  // panel opens far more often than a plan changes, and a plan changes from
  // the account page this menu leads to.
  useEffect(() => {
    if (!signedIn || type !== undefined) return
    return read()
  }, [signedIn, type, read])

  // An open without a plan means the read above is still settling or failed:
  // ask again. A request already running is shared, so this costs nothing while
  // the page's read is in flight.
  useEffect(() => {
    if (!open || type !== undefined) return
    return read()
  }, [open, type, read])

  useEffect(() => { if (open && signedIn) warmSettings() }, [open, signedIn, warmSettings])

  /**
   * Read the notifications and keep them.
   * @returns a function that drops an answer arriving after unmount.
   */
  const noticeReads = useRef(0)
  const readNotices = useCallback((): (() => void) => {
    let live = true
    // Reads overlap when changes arrive close together; only the latest one's answer is kept.
    const read = ++noticeReads.current
    void notices?.list().then((answer) => {
      if (!live || read !== noticeReads.current) return
      setNoticesFailed(answer === undefined)
      if (answer !== undefined) setNoticeList(current => sameList(current, answer) ? current : answer)
    })
    return () => { live = false }
  }, [notices])

  // Read with the page, so the count is on the row when the menu opens, and again on every open.
  useEffect(() => {
    if (!signedIn || (noticeList !== undefined && !open)) return
    return readNotices()
  }, [signedIn, open, noticeList === undefined, readNotices])

  // Read again whenever the list changes elsewhere, so an offer, an answer or a new role shows without a reload.
  useEffect(() => {
    if (!signedIn || notices === undefined) return
    let stopRead: (() => void) | undefined
    const stopFollow = notices.follow(() => {
      stopRead?.()
      stopRead = readNotices()
    })
    return () => {
      stopFollow()
      stopRead?.()
    }
  }, [signedIn, notices, readNotices])

  const openNotices = useCallback(() => {
    setOpen(false)
    setAnswerFailure(undefined)
    setNoticesOpen(true)
    const unseen = noticeList?.items.filter(item => !item.read).map(item => item.id) ?? []
    if (unseen.length === 0 || notices === undefined) return
    void notices.markRead(unseen).then((answer) => {
      if (answer !== undefined) setNoticeList(current => sameList(current, answer) ? current : answer)
    })
  }, [noticeList, notices])
  const closeNotices = useCallback(() => { setNoticesOpen(false) }, [])

  const answer = useCallback((item: AccountOfferNotification, accept: boolean) => {
    if (notices === undefined) return
    const { offerId } = item
    setAnswering(offerId)
    setAnswerFailure(undefined)
    const answered = accept
      ? notices.accept(offerId)
      : notices.decline(offerId).then(failure => failure === undefined ? {} : { failure })
    void answered.then((outcome) => {
      setAnswering(undefined)
      if ('failure' in outcome) setAnswerFailure({ offerId, failure: outcome.failure })
      readNotices()
      if ('sessionId' in outcome) {
        closeNotices()
        notices.open(outcome.sessionId)
      }
      if ('projectId' in outcome && item.offerKind === 'invite') {
        closeNotices()
        notices.joined(outcome.projectId, item.title, item.from)
      }
    })
  }, [notices, readNotices, closeNotices])

  const close = useCallback(() => {
    setOpen(false)
    trigger.current?.focus()
  }, [])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') close()
  }, [close])

  const settings = useCallback(() => {
    setOpen(false)
    openSettings()
  }, [openSettings])

  // A language card left open behind a dismissed menu would still be showing
  // when the reader opens the avatar again.
  useEffect(() => {
    if (!open) setLanguageOpen(false)
  }, [open])

  useEffect(() => {
    const remember = (event: PointerEvent): void => { pressTarget.current = event.target }
    document.addEventListener('pointerdown', remember, true)
    return () => { document.removeEventListener('pointerdown', remember, true) }
  }, [])

  /**
   * Close the card from its own dismissal, taking the menu with it when the
   * press that closed it was outside the menu as well.
   */
  const closeLanguage = useCallback(() => {
    setLanguageOpen(false)
    const target = pressTarget.current
    if (target instanceof Node && root.current?.contains(target) !== true) setOpen(false)
  }, [])

  const pickLanguage = useCallback((id: string) => {
    setLanguageOpen(false)
    setLocale(id)
  }, [setLocale])

  // The picture and the name are the reader, so they lead to the page about
  // them rather than to the settings landing page.
  const account = useCallback(() => {
    setOpen(false)
    openSettings(ACCOUNT_SECTION)
  }, [openSettings])

  const install = useCallback(() => {
    setOpen(false)
    void installApp().then((outcome) => {
      if (outcome === 'ios' || outcome === 'android') setInstallSteps(outcome)
    })
  }, [installApp])
  const closeInstallSteps = useCallback(() => { setInstallSteps(undefined) }, [])

  // Nobody signed in means no Aeven authority on this page at all; the shell
  // keeps the shape it has without this plugin.
  if (person === undefined) return null

  const avatar = {
    ...person.displayName === undefined ? {} : { name: person.displayName },
    ...person.email === undefined ? {} : { email: person.email },
    ...person.imageUrl === undefined ? {} : { imageUrl: person.imageUrl },
    alt: t('avatar.alt'),
  }
  const unread = noticeList?.unread ?? 0
  const plan = type === undefined
    ? undefined
    : t('plan.status', { plan: type.plan === FREE_PLAN ? t('plan.free') : type.name ?? type.plan })
  const profile = (
    <>
      <Avatar {...avatar} />
      <span className="profile-info">
        <span className="profile-name">{person.displayName}</span>
        {plan !== undefined && <span className={css.plan}>{plan}</span>}
      </span>
    </>
  )

  return (
    <div ref={root} className={`aeven-account ${css.mount}`} onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className={`tippy-button ${css.trigger}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('trigger.aria')}
        onClick={() => { setOpen(!open) }}
      >
        <Avatar {...avatar} pointer />
        {unread > 0 && <span className={`${css.count} ${css.onAvatar}`} aria-hidden="true">{unread}</span>}
      </button>
      {motion.present && (
        <div ref={panel} className={`${css.popover} ${motion.className}`} {...motion.props}>
          <div
            className="tippy-box"
            data-theme="menu"
            data-state="visible"
            data-animation="tippy-show"
            data-placement="bottom-end"
            role="menu"
          >
            <div className="tippy-content no-scrollbar" data-state="visible">
              <div className="menu-container">
                <button
                  type="button"
                  className={`profile-overview ${css.profile}`}
                  role="menuitem"
                  onClick={account}
                >
                  {profile}
                </button>

                {installOffer() !== undefined && (
                  <button type="button" className="menu-button" role="menuitem" onClick={install}>
                    <span className="icon" dangerouslySetInnerHTML={{ __html: INSTALL_ICON }} />
                    <span className="txt">{t('install')}</span>
                  </button>
                )}

                <button type="button" className="menu-button" role="menuitem" onClick={settings}>
                  <span className="icon" dangerouslySetInnerHTML={{ __html: SETTINGS_ICON }} />
                  <span className="txt">{t('settings')}</span>
                </button>

                <Menu
                  open={languageOpen}
                  onClose={closeLanguage}
                  items={languages.map(language => ({ id: language.id, label: language.label }))}
                  selectedId={activeLanguage}
                  onSelect={pickLanguage}
                  align="end"
                  portal
                  anchor={(
                    <button
                      type="button"
                      className="menu-button"
                      role="menuitem"
                      aria-haspopup="menu"
                      aria-expanded={languageOpen}
                      onClick={() => { setLanguageOpen(current => !current) }}
                    >
                      <span className="icon" dangerouslySetInnerHTML={{ __html: LANGUAGE_ICON }} />
                      <span className="txt">{t('language')}</span>
                    </button>
                  )}
                />

                {person.helpCenterUrl !== undefined && (
                  <a
                    className={`menu-button ${css.link}`}
                    role="menuitem"
                    href={`${person.helpCenterUrl}/${t('helpCenter.locale')}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => { setOpen(false) }}
                  >
                    <span className="icon" dangerouslySetInnerHTML={{ __html: HELP_CENTER_ICON }} />
                    <span className="txt">{t('helpCenter')}</span>
                  </a>
                )}

                {notices !== undefined && (
                  <button type="button" className="menu-button" role="menuitem" onClick={openNotices}>
                    <span className="icon" dangerouslySetInnerHTML={{ __html: NOTIFICATIONS_ICON }} />
                    <span className="txt">{t('notifications')}</span>
                    {unread > 0 && <span className={css.count}>{unread}</span>}
                  </button>
                )}

                <button type="button" className="menu-button" role="menuitem" onClick={signOut}>
                  <span className="icon" dangerouslySetInnerHTML={{ __html: LOGOUT_ICON }} />
                  <span className="txt">{t('logout')}</span>
                </button>

              </div>
            </div>
          </div>
        </div>
      )}
      <Modal
        open={noticesOpen}
        onClose={closeNotices}
        title={t('notifications')}
        closeLabel={t('notifications.close')}
        {...noticeList === undefined || noticeList.items.length === 0
          ? { description: t(noticesFailed ? 'notifications.loadFailed' : 'notifications.empty') }
          : {}}
      >
        {noticeList !== undefined && noticeList.items.length > 0 && (
          <ul className={css.notices}>
            {noticeList.items.map(item => (
              <li key={item.id} className={css.notice}>
                <span className={css.noticeText}>
                  {item.kind === 'mention'
                    ? t(item.title === '' ? 'notifications.mentionUntitled' : 'notifications.mention', { name: item.from, title: item.title })
                    : t(noticeKeys(item)[item.kind], { name: item.from, title: item.title })}
                </span>
                <span className={css.noticeTime}>{dateFormat(activeLanguage).format(item.at)}</span>
                {item.kind !== 'mention' && answerFailure?.offerId === item.offerId && (
                  <span className={css.noticeError} role="alert">
                    {answerFailure.failure === 'locked'
                      ? t('notifications.locked')
                      : answerFailure.failure === 'waiting-for-sender'
                        ? t(noticeKeys(item).waiting, { name: item.from })
                        : answerFailure.failure === 'database-limit'
                          ? t('notifications.databaseLimit')
                          : t('notifications.failed')}
                  </span>
                )}
                {item.kind === 'mention' && notices !== undefined && (
                  <span className={css.noticeActions}>
                    <Button variant="primary" size="sm" onClick={() => { closeNotices(); notices.open(item.sessionId) }}>
                      {t('notifications.open')}
                    </Button>
                  </span>
                )}
                {item.kind === 'offer' && (
                  <span className={css.noticeActions}>
                    <PersonSafetyMenu person={{ offerId: item.offerId, name: item.from }} />
                    <Button variant="outline" size="sm" disabled={answering !== undefined} onClick={() => { answer(item, false) }}>
                      {t('notifications.decline')}
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={answering !== undefined && answering !== item.offerId}
                      busy={answering === item.offerId}
                      onClick={() => { answer(item, true) }}
                    >
                      {t('notifications.accept')}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Modal>
      <Modal
        open={installSteps !== undefined}
        onClose={closeInstallSteps}
        title={t('install.title')}
        closeLabel={t('install.close')}
        description={t(installSteps === 'ios' ? 'install.ios' : 'install.android')}
        footer={<Button variant="primary" onClick={closeInstallSteps}>{t('install.ok')}</Button>}
      />
    </div>
  )
}

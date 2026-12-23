/**
 * Browser half of the Aeven account menu.
 *
 * The reader AVN already authenticated is the reader this shows: it reads the
 * session the authentication library restored before the plugin graph booted,
 * and asks Aeven for nothing of its own.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createReadCache } from '@aeven/client-store'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-layout/client'
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/client-ui-session/client'
import type {} from '@aeven/client-ui-settings/client'
import type {} from '@aeven/api-workspace-controller/client'
import type { ClientRemote, RemoteResult } from '@aeven/api-remotes/client'
import type { ISessions } from '@aeven/api-session-controller/client'
import type { ProjectNotificationId, ProjectOfferId, ProjectOfferResult } from '@aeven/host-project-offer/types'
import {
  AccountMenu,
  type AccountMenuInjected,
  type AccountNotificationFailure,
  type AccountNotificationList,
  type AccountNotifications,
  type AccountReader,
  type AccountType,
} from './AccountMenu.tsx'
import { AccountSection, warmAccountSection, type AccountSectionInjected } from './AccountSection.tsx'
import type { CloudSubscription } from './cloud.ts'
import { InvitationJoin, type InvitationHost } from './invitation.ts'
import { InvitationDialog, type InvitationDialogInjected } from './InvitationDialog.tsx'
import { en, es, NS, zh, type AccountAevenKey } from './locales.ts'
import { storeAccess, storeShell } from './store.ts'

export type { AccountMenuInjected, AccountMenuProps, AccountReader } from './AccountMenu.tsx'
export type { AccountSectionInjected, AccountSectionProps } from './AccountSection.tsx'
export type { InvitationDialogInjected, InvitationDialogProps } from './InvitationDialog.tsx'
export type { InvitationFailure, InvitationState } from './invitation.ts'
export type {
  PlanSeller, StoreAccess, StoreId, StoreItem, StoreOutcome, StorePermit, StorePrice, StoreProduct, StorePurchase, StoreShell,
} from './store.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Show an invitation to a shared workspace or chat, for the reader to accept or decline, as when the notification
     * naming it was tapped.
     * @mode emit
     * @param offerId - the invitation's id.
     */
    'invitation/open'(offerId: string): void
  }
}

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Aeven account-menu copy. */
    'account.aeven': AccountAevenKey
  }

  interface SlotMap {
    /**
     * Rows under two-step verification in Account → Security: passkeys, the encryption they hold, the recovery key.
     * The owner passes the signed-in account's email, which names the passkeys created there.
     */
    'account.security': { kind: 'single'; scope: 'root'; owner: AccountSecurityOwnerProps }
  }
}

/** What Account → Security hands the rows it hosts. */
export interface AccountSecurityOwnerProps {
  /** Whether the reader sees the Account page; it stays mounted behind other settings and the closed panel. */
  readonly shown: boolean
  /** The signed-in account's email, absent when the profile names none. */
  readonly email?: string
}

/** Settings section id of the Account page. */
const ACCOUNT_SECTION = 'account'

/** The page's authenticated Host transport, absent where the page installed none. */
interface PageTransport {
  fetch(input: URL, init: RequestInit): Promise<Response>
}

/**
 * Send one request through the page's authenticated Host transport, as the page's RPC calls are sent.
 * @param input - the Host URL.
 * @returns the Host's response.
 */
function hostFetch(input: URL): Promise<Response> {
  const transport = (globalThis as { __AVN_TRANSPORT__?: PageTransport }).__AVN_TRANSPORT__
  if (transport !== undefined) return transport.fetch(input, { method: 'GET' })
  return globalThis.fetch(input, { method: 'GET', credentials: 'include' })
}

/** The Host route `@aeven/host-account-data` streams the reader's data export from, relative to the page. */
const EXPORT_ROUTE = 'api/account-data/export'

/** The Host route answering how far the reader's running export is, relative to the page. */
const PROGRESS_ROUTE = 'api/account-data/export/progress'

/** Required services for locale registration, the header seat, and the Account page. */
export const inject = ['slots', 'locale']

/**
 * The one call of the `uiWorkspace` service this plugin makes. Its package depends on this one through the sync
 * settings, so the type cannot be imported from it.
 */
interface WorkspaceNavigation {
  startSession(workspaceId: string): void
}

/** The address an invitation's mail links to; the auth library's route, which a plugin bundle cannot import. */
const INVITE_ADDRESS = /^\/invite\/([0-9a-f]{32})\/*$/

/** Query of an invitation address opened from a notification, which asks before joining. */
const REVIEW_PARAM = 'review'

/** Page global the authentication gate states the reader on. */
interface ReaderScope {
  __AVN_AEVEN_READER__?: AevenReader
}

/**
 * The signed-in reader.
 *
 * The gate is linked into the boot kernel, which no plugin bundle can import,
 * so it states the reader on the page and this reads it from there.
 * @returns the reader, or undefined when nobody is signed in.
 */
function publishedReader(): AevenReader | undefined {
  return (globalThis as ReaderScope).__AVN_AEVEN_READER__
}

/**
 * The reader as the menu draws them.
 * @returns the reader, or undefined when nobody is signed in.
 */
function currentReader(): AccountReader | undefined {
  const reader = publishedReader()
  if (reader === undefined) return undefined
  return {
    userId: reader.userId,
    ...reader.displayName === undefined ? {} : { displayName: reader.displayName },
    ...reader.email === undefined ? {} : { email: reader.email },
    ...reader.imageUrl === undefined ? {} : { imageUrl: reader.imageUrl },
    ...reader.helpCenterUrl === undefined ? {} : { helpCenterUrl: reader.helpCenterUrl },
  }
}

/** The projectOffer Remote, present where the Host mounts `@aeven/host-project-offer`. */
type OfferRemote = ClientRemote['projectOffer']

/**
 * The value of a projectOffer call, or undefined when the call or the Host refused it.
 * @param carried - the Remote call's settled result.
 * @returns the value.
 */
function valueOf<T>(carried: RemoteResult<ProjectOfferResult<T>>): T | undefined {
  return carried.ok && carried.value.ok ? carried.value.value : undefined
}

/**
 * Why an answer to an offer did not go through, or undefined when it did.
 * @param carried - the Remote call's settled result.
 * @returns the failure the dialog names.
 */
function failureOf(carried: RemoteResult<ProjectOfferResult<unknown>>): AccountNotificationFailure | undefined {
  if (!carried.ok) return 'failed'
  if (carried.value.ok) return undefined
  const { code } = carried.value.error
  return code === 'locked' || code === 'waiting-for-sender' || code === 'database-limit' ? code : 'failed'
}

/**
 * The Notifications operations over the projectOffer Remote.
 * @param remote - the Remote.
 * @param open - opens a chat.
 * @param joined - opens the shared workspace or chat of an invitation the reader accepted.
 * @returns the operations.
 */
function noticesOver(remote: OfferRemote, open: (sessionId: string) => void, joined: AccountNotifications['joined']): AccountNotifications {
  // Reading the list also reads the account's shared projects on the Host, which updates every Workspace they change.
  const follow = (listener: () => void): (() => void) => publishedReader()?.onNotifications(listener) ?? (() => {})
  // The menu hands back only ids this Remote listed, so they carry the brands they were listed with.
  return {
    list: async (): Promise<AccountNotificationList | undefined> => valueOf(await remote.notifications()),
    markRead: async ids => valueOf(await remote.markRead({ ids: ids as readonly ProjectNotificationId[] })),
    accept: async (offerId) => {
      const carried = await remote.accept({ offerId: offerId as ProjectOfferId })
      const failure = failureOf(carried)
      if (failure !== undefined) return { failure }
      const value = carried.ok && carried.value.ok ? carried.value.value : undefined
      if (value === undefined) return {}
      if ('projectId' in value) return { projectId: value.projectId }
      return 'sessionId' in value ? { sessionId: value.sessionId } : {}
    },
    decline: async offerId => failureOf(await remote.decline({ offerId: offerId as ProjectOfferId })),
    open,
    joined,
    follow,
  }
}

/**
 * What taking up an invitation reads and calls.
 * @param ctx - Client root context.
 * @param offers - the projectOffer Remote, or undefined where the Host mounts none.
 * @returns the calls.
 */
function invitationHost(ctx: ClientContext, offers: () => OfferRemote | undefined): InvitationHost {
  // `ctx.get`: these belong to the chat surface, absent where no chat is mounted.
  const sessions = (): ISessions | undefined => ctx.get('sessions')
  const listed = (): string => `${String(ctx.get('workspaces')?.list.getSnapshot().items.length)}/${String(sessions()?.list.getSnapshot().ids.length)}`
  return {
    read: offerId => publishedReader()?.invitation(offerId) ?? Promise.reject(new Error('account: nobody is signed in')),
    email: () => publishedReader()?.email,
    accept: async (offerId) => {
      const carried = await offers()?.accept({ offerId: offerId as ProjectOfferId })
      const failure = carried === undefined ? 'failed' : failureOf(carried)
      return failure === undefined || failure === 'locked' ? failure : 'failed'
    },
    decline: async (offerId) => {
      const carried = await offers()?.decline({ offerId: offerId as ProjectOfferId })
      return carried !== undefined && failureOf(carried) === undefined
    },
    projects: async () => {
      const carried = await offers()?.projects()
      const projects = carried === undefined ? undefined : valueOf(carried)?.projects
      return projects?.map(project => ({
        ...project,
        members: project.members.map(({ name, role, image }) => {
          const imageUrl = image === null ? undefined : publishedReader()?.pictureUrl(image)
          return { name, role, ...imageUrl === undefined ? {} : { imageUrl } }
        }),
      }))
    },
    open: (project) => {
      if (project.kind === 'chat') {
        const chats = sessions()
        const chat = chats?.list.getSnapshot().ids.find(id => id === project.sessionId)
        if (chats === undefined || chat === undefined) return false
        chats.open(chat)
        return true
      }
      const workspace = ctx.get('workspaces')?.list.getSnapshot().items.find(item => item.workspaceId === project.linkedWorkspaceId)
      const navigation = (ctx as unknown as { get(name: 'uiWorkspace'): WorkspaceNavigation | undefined }).get('uiWorkspace')
      if (workspace === undefined || navigation === undefined) return false
      navigation.startSession(workspace.workspaceId)
      return true
    },
    follow: (listener) => {
      let seen = listed()
      // The lists also change with every reply; only a workspace or chat that arrived can be the invitation's.
      const onList = (): void => {
        const now = listed()
        if (now === seen) return
        seen = now
        listener()
      }
      const disposers = [
        publishedReader()?.onNotifications(listener),
        ctx.get('workspaces')?.list.subscribe(onList),
        sessions()?.list.subscribe(onList),
      ]
      return () => { for (const dispose of disposers) dispose?.() }
    },
    switchAccount: (offerId) => {
      void publishedReader()?.signOut().finally(() => { window.location.assign(`/invite/${offerId}`) })
    },
  }
}

/**
 * Take the invitation the address names off it, so the address shows the chat that opens.
 * @returns the invitation and whether to ask before joining, or undefined on any other address.
 */
function takeAddressedInvitation(): { readonly offerId: string; readonly review: boolean } | undefined {
  const offerId = INVITE_ADDRESS.exec(window.location.pathname)?.[1]
  if (offerId === undefined) return undefined
  const review = new URLSearchParams(window.location.search).has(REVIEW_PARAM)
  window.history.replaceState(null, '', '/')
  return { offerId, review }
}

/** Register the dictionaries and the resident navigation-band account menu. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-account-aeven: dictionaries')

  // One cache for both faces: the menu names the plan the account page reads,
  // so a change made on one must not leave the other showing the old answer. A
  // write can move any key (a top-up changes the wallet and the allowance), so
  // a non-GET drops every one of them.
  const cache = createReadCache()
  const cloud = <T>(path: string, init?: RequestInit): Promise<T> => {
    const current = publishedReader()
    if (current === undefined) return Promise.reject(new Error('account: nobody is signed in'))
    if (init !== undefined) {
      cache.invalidate()
      return current.cloud<T>(path, init)
    }
    return cache.read<T>(path, () => current.cloud<T>(path, init))
  }

  /**
   * The plan the reader is on, as the account page reads it.
   * @returns the plan id and its name, or undefined when it could not be read.
   */
  const accountType = async (): Promise<AccountType | undefined> => {
    try {
      const subscription = await cloud<CloudSubscription>('/subscription')
      return { plan: subscription.plan, name: subscription.planName }
    } catch {
      // A menu that cannot read the plan draws no plan line: it has no way to
      // act on the failure, and the account page is one click away.
      return undefined
    }
  }

  // `ctx.get`, not a declared injection: the Remote exists only where the Host mounts project offers.
  const offers = (): OfferRemote | undefined => ctx.get('remote.projectOffer') as OfferRemote | undefined
  const join = new InvitationJoin(invitationHost(ctx, offers))

  // One operations object per mounted Remote, so the menu's effects keyed on it do not run on every render.
  let notices: { remote: OfferRemote; operations: AccountNotifications } | undefined
  const notifications = (): AccountNotifications | undefined => {
    const remote = offers()
    if (remote === undefined) return undefined
    if (notices?.remote !== remote) {
      // `ctx.get`: the session list is the chat surface's, absent where no chat is mounted.
      const open = (sessionId: string): void => { ctx.get('sessions')?.open(sessionId as Parameters<ISessions['open']>[0]) }
      notices = { remote, operations: noticesOver(remote, open, (projectId, title, from) => { void join.arrive(projectId, title, from) }) }
    }
    return notices.operations
  }

  const warmSettings = (): void => { warmAccountSection(section) }

  const injected = (): AccountMenuInjected => ({
    reader: currentReader,
    openSettings: (section) => { ctx.emit('settings/open', section) },
    accountType,
    warmSettings,
    // A full load, not a route change: signing out invalidates the credential
    // every plugin was booted with, so the page starts again at the gate.
    signOut: () => {
      const reader = publishedReader()
      if (reader === undefined) return
      void reader.signOut().finally(() => { window.location.assign('/') })
    },
    // The menu draws the languages the locale service publishes rather than a
    // list of its own, so a language pack registered elsewhere appears here too.
    hooks: { locale: ctx.locale },
    setLocale: (id) => {
      ctx.locale.setLocale(id)
      // The mail server reads the account, not the page: a choice kept only in the browser
      // would leave every message in the language it was written in before. A failed write is
      // not worth an error here — the switch itself worked, and the next one tries again.
      const reader = publishedReader()
      if (reader !== undefined) void reader.setLocale(id).catch(() => undefined)
    },
    installOffer: () => publishedReader()?.installOffer(),
    // The row only shows while a reader is published; without one there are only steps to show.
    installApp: () => publishedReader()?.installApp() ?? Promise.resolve('android'),
    notifications,
  })

  // The frame's corner, not a Session header seat: whether a reader is signed
  // in is a fact about the app, not about a Session, and a fresh install opens
  // on the no-Session hero where that header never renders. The corner is also
  // laid out against the frame rather than inside the centre column, so the
  // avatar holds one place on screen while the right sidebar takes width from
  // that column.
  ctx.slots.inject(
    'shell.corner',
    () => ctx.slots.register({
      name: 'shell.corner',
      id: 'aeven-account',
      order: 100,
      locale: NS,
      inject: injected,
    }, AccountMenu),
  )

  // Nobody signed in has no account to show; the page is registered only
  // when the gate stated a reader, so a deployment without Aeven has no tab.
  const reader = publishedReader()
  if (reader === undefined) return

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'invitation',
    locale: NS,
    inject: (): InvitationDialogInjected => ({
      hooks: { invitation: join.state },
      accept: () => { join.accept() },
      decline: () => { join.decline() },
      retry: () => { join.retry() },
      switchAccount: () => { join.switchAccount() },
      close: () => { join.close() },
    }),
  }, InvitationDialog))
  ctx.effect(() => () => { join.close() }, 'ui-account-aeven: invitation being joined')
  ctx.on('invitation/open', (offerId) => { void join.open(offerId, true) })
  const addressed = takeAddressedInvitation()
  // The Remote mounts with the Host connection, which may come after this plugin.
  if (addressed !== undefined) ctx.inject(['remote.projectOffer'], () => { void join.open(addressed.offerId, addressed.review) })

  // The account's language is the reader's wherever they set it — here, on the
  // Aeven website, or on another device — so the app takes it when it boots and
  // whenever the account socket reports a change. A language this app does not
  // offer, or the one already active, changes nothing; switching writes the Host
  // preference too, so the next boot starts in it.
  const followAccountLocale = (locale: string | undefined): void => {
    const snapshot = ctx.locale.getSnapshot()
    if (locale === undefined || locale === snapshot.active) return
    if (!snapshot.locales.some(entry => entry.id === locale)) return
    ctx.locale.setLocale(locale)
  }
  followAccountLocale(reader.locale)
  ctx.effect(() => reader.onLocale(followAccountLocale), 'ui-account-aeven: account language')
  const t = ctx.locale.bind(NS)
  // The two-factor status changes only when the reader changes it, and that happens
  // on this page, so the answer outlives the visit: a return to Account paints the
  // switch from here instead of spending a round trip before it can draw.
  let knownSecurity: boolean | undefined
  const shell = storeShell()
  const store = shell === undefined ? undefined : storeAccess(shell, cloud)
  // From the start, not from the Account page: a purchase interrupted earlier, or approved later, is granted here.
  if (store !== undefined) ctx.effect(() => store.connect(), 'ui-account-aeven: purchases of the phone\'s app store')
  const section: AccountSectionInjected = {
    reader: currentReader,
    signOut: injected().signOut,
    cloud,
    mfa: reader.mfa,
    security: {
      cached: () => knownSecurity,
      read: () => reader.mfa('status').then((answer) => {
        knownSecurity = answer.enabled === true
        return knownSecurity
      }),
      record: (enabled) => { knownSecurity = enabled },
    },
    setImage: image => reader.setImage(image),
    removeImage: () => reader.removeImage(),
    cached: (path: string) => cache.peek<unknown>(path),
    exportUrl: EXPORT_ROUTE,
    fetchExport: () => hostFetch(new URL(EXPORT_ROUTE, document.baseURI)),
    exportProgress: async () => {
      const response = await hostFetch(new URL(PROGRESS_ROUTE, document.baseURI))
      if (!response.ok) return undefined
      const { fraction } = await response.json() as { fraction?: unknown }
      return typeof fraction === 'number' ? fraction : undefined
    },
    ...store === undefined ? {} : { store },
    requestDeletion: (email, code) => reader.account<{ purgeAt: string }>('/delete', {
      method: 'POST',
      body: JSON.stringify({ email, ...code === undefined ? {} : { code } }),
    }),
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: ACCOUNT_SECTION,
    order: 10,
    label: () => t('section.nav'),
    locale: NS,
    children: { 'account.security': { kind: 'single', scope: 'root' } },
    inject: () => section,
  }, AccountSection))
}

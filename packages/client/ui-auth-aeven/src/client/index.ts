/**
 * The Aeven authentication surface for the AVN web client.
 *
 * AVN does not authenticate anyone itself: Aeven owns the credential, and this
 * presents Aeven's own screens so a reader signs in once, in one place. The
 * gate runs before the plugin graph, so no plugin ever sees an unauthenticated
 * context.
 * @module @aeven/client-ui-auth-aeven/client
 */

export { Authenticate, type AuthenticateProps } from './auth/views/Authenticate.tsx'
export { OauthResult, type OauthResultProps } from './auth/views/OauthResult.tsx'
export { matchAuthRoute, type AuthRouteMatch } from './auth/route-match.ts'
export { mountAiConsentScreen, mountAppAuthorizeScreen, mountAuthScreen, mountNameScreen, mountRestoreScreen, type AuthScreenCover, type AuthScreenExit, type MountedAuthScreen } from './auth/mount.tsx'
export { NameCheck, type NameCheckProps } from './auth/views/NameCheck.tsx'
export { AppAuthorize, type AppAuthorizeProps } from './auth/views/AppAuthorize.tsx'
export { RestoreAccount, type RestoreAccountProps } from './auth/views/RestoreAccount.tsx'
export { AiConsent, type AiConsentProps } from './auth/views/AiConsent.tsx'
export { aiConsentGiven, withdrawAiConsent } from './auth/services/ai-consent.ts'
export { APP_AUTHORIZE_ROUTE, AUTH_ROUTES, AUTH_ROUTE_PREFIXES, INVITE_ROUTE, invitationOf, isAppAuthorizeRoute, isAuthRoute, navigateRoute } from './auth/services/routes.ts'
export {
  cachedProfile, forgetCachedProfile, session, storage,
  type AevenProfile, type UserConfig,
} from './auth/services/session.ts'
export { appSignInRunning } from './auth/services/app-session.ts'
export { currentBearer } from './auth/services/tokens.ts'
export { authLocale } from './locales.ts'
export { holdSession, onAccountLocale, onAccountNotifications, onSessionEnded, pageIsLeaving } from './auth/services/watch.ts'
export { signOut, getProfile, AevenApiError } from './auth/services/api.ts'
export { loadSignInInvitation, settleInvitationReturn, type Invitation, type InvitationProjectKind, type OpenInvitation, type SettledInvitation } from './auth/services/invitation.ts'
export { publishReader, publishedReader, type AevenReader } from './auth/services/reader.ts'
export type { PasskeyUnlock } from './auth/services/passkey-unlock.ts'
// Exported from the entry the boot kernel loads, so `beforeinstallprompt` is captured from the first moment.
export { installApp, installOffer, type InstallOffer, type InstallOutcome } from './auth/services/install.ts'
export { aevenConfig, mediaUrl, socketUrl, webUrl, type AevenClientConfig } from './auth/services/config.ts'

import { getProfile } from './auth/services/api.ts'
import { followAppSignIn } from './auth/services/app-session.ts'
import { aevenConfig } from './auth/services/config.ts'
import { isSessionRefusal } from './auth/services/errors.ts'
import { AUTH_ROUTES, isAuthRoute, navigateRoute } from './auth/services/routes.ts'
import { adoptPendingLocale, publishReader } from './auth/services/reader.ts'
import { cachedProfile, session, storage, type AevenProfile } from './auth/services/session.ts'
import { bearerToken, usableToken } from './auth/services/tokens.ts'
import { sessionBearer, watchSession, hostRefusedSession, leaveForSignIn, noteHostRefusal, pageIsLeaving } from './auth/services/watch.ts'
import { authLocalePending } from './locales.ts'
import { adoptEarlyRequests, type EarlyAnswers } from './early-answers.ts'
import type { EarlyRead } from './early-requests.ts'

export type { EarlyAnswers } from './early-answers.ts'
export type { EarlyRead } from './early-requests.ts'

/** How the gate resolved for this page load. */
export type AuthGateResult =
  /** A session was restored; the application may boot. */
  | { readonly state: 'authenticated'; readonly userId: string }
  /** A session was restored, but nobody has named this reader yet. */
  | { readonly state: 'unnamed'; readonly userId: string }
  /** A session was restored for an account waiting out its deletion grace period; the restore screen owns the page. */
  | { readonly state: 'pendingDeletion'; readonly userId: string; readonly purgeAt: string }
  /** Nobody is signed in; an authentication screen owns the page. */
  | { readonly state: 'unauthenticated' }
  /** No Aeven authority is configured, so this harness authenticates nobody. */
  | { readonly state: 'disabled' }

/**
 * How a restored profile resolves the gate.
 *
 * A name is what every surface calls the reader by, and the API records
 * whether they chose one — a name it derived from a social profile is not a
 * choice, and an account that never picked one answers nothing here. Both are
 * the state the naming step exists for, so only an explicit true boots.
 * @param profile - the restored profile, read live or kept from the last load.
 * @returns whether the application may boot, or the naming step owns the page.
 */
function gateResultFor(profile: AevenProfile): AuthGateResult {
  if (profile.deletion !== undefined) {
    return { state: 'pendingDeletion', userId: profile.userId, purgeAt: profile.deletion.purgeAt }
  }
  return profile.displayNameSet === true
    ? { state: 'authenticated', userId: profile.userId }
    : { state: 'unnamed', userId: profile.userId }
}

/**
 * The kept profile, when it can restore the reader before Aeven answers.
 *
 * It can when the browser also holds an unexpired bearer for the same account, so the first Host request is
 * authenticated without a renewal, and the profile already carries a chosen name, so the gate's answer does not
 * depend on the read. A pending language pick needs the live profile first, and a Host refusal says the refresh
 * cookie identifies nobody.
 * @returns the profile to restore from, or undefined when the gate must wait for Aeven.
 */
function heldProfile(): AevenProfile | undefined {
  const kept = cachedProfile()
  if (kept === undefined || kept.displayNameSet !== true || kept.deletion !== undefined) return undefined
  if (hostRefusedSession() || authLocalePending()) return undefined
  if (storage.getItem('userId') !== kept.userId) return undefined
  const bearer = bearerToken(kept.userId)
  return bearer !== undefined && usableToken(bearer, kept.userId) ? kept : undefined
}

/**
 * Restore the Aeven session, if there is one.
 *
 * A reader whose kept profile and held bearer are both usable is restored from them at once, and the profile
 * read then runs beside the application's boot: its answer replaces the kept profile, and a refusal ends the
 * session. Otherwise the gate reads the profile, which refreshes the access token through the cookie when
 * the held one has expired — the same sequence the Aeven client performs on
 * load, so a reader signed in there is signed in here without signing in
 * again.
 *
 * An Aeven that cannot be reached does not end the session. The Host verifies
 * the year-long refresh cookie against its own copy of the secret, so it still
 * identifies the reader with Aeven down and the application runs on local
 * providers; the kept profile names them until Aeven answers again.
 *
 * On the app sign-in page the session is the one the reader signs in to the app with, never the browser's.
 * @returns how the gate resolved.
 */
export async function restoreSession(): Promise<AuthGateResult> {
  // Without an Aeven API configured there is no authority to ask, and the
  // harness behaves as it always has.
  if (aevenConfig().apiUrl === undefined) return { state: 'disabled' }
  if (followAppSignIn(window.location)) session.reset()
  const held = heldProfile()
  if (held !== undefined) {
    session.adoptProfile(held)
    publishReader()
    void getProfile().then(() => { publishReader() }, (error: unknown) => {
      // Aeven refused the credential the kept profile was restored beside: the session has ended. An Aeven
      // that cannot be reached leaves the kept profile standing, as it does below.
      if (isSessionRefusal(error)) leaveForSignIn()
    })
    return gateResultFor(held)
  }
  try {
    const profile = await getProfile()
    adoptPendingLocale()
    publishReader()
    return gateResultFor(profile)
  } catch (error) {
    // Aeven refusing the credential ends the session; Aeven being unreachable
    // says nothing about it, and signing the reader out over an outage would
    // put an authentication screen between them and providers that are still
    // running. The cookie the Host authenticates by outlives the outage — but
    // once the Host has refused a request this document presented nothing for,
    // that cookie identifies nobody, and a kept profile would rebuild a
    // signed-in application whose every call is unauthenticated.
    const kept = isSessionRefusal(error) || hostRefusedSession() ? undefined : cachedProfile()
    if (kept !== undefined) {
      session.adoptProfile(kept)
      publishReader()
      // The kept profile decides this the same way a live one does: a reader
      // who had a name keeps it through the outage, and one who never chose
      // one was already at the naming step, which needs the API either way.
      return gateResultFor(kept)
    }
    session.reset()
    publishReader()
    return { state: 'unauthenticated' }
  }
}

/**
 * Send an unauthenticated reader to the sign-in screen, remembering where they
 * were so they return there afterwards.
 * @param address - the path they asked for, with its query string, which the app sign-in page reads its request from.
 * @param create - open the screen that creates an account instead, as for an invited address without one.
 */
export function requireSignIn(address: string, create = false): void {
  // An authentication path is where they already are; recording it as the
  // destination would return them to the sign-in screen after signing in.
  const pathname = address.split('?')[0] ?? address
  if (!isAuthRoute(pathname) && pathname !== AUTH_ROUTES.home) {
    storage.setItem('authReferrer', address)
  }
  navigateRoute(create ? AUTH_ROUTES.signUp : AUTH_ROUTES.signIn)
}

/** The transport seam the connection plugin reads before it builds its caller. */
interface TransportHooks {
  fetch?: (input: URL, init: RequestInit) => Promise<Response>
  socketCredential?: () => Promise<string>
  early?: EarlyAnswers
}

/** The watcher the last install started, so a second install replaces rather than stacks it. */
let stopWatching: (() => void) | undefined

/**
 * Attach the Aeven bearer to every AVN RPC call, and keep the session alive.
 *
 * AVN's own API is fenced by the same authority as Aeven's. HTTP presents the
 * bearer as `Authorization`; a browser cannot set a header on a WebSocket
 * upgrade, so the Remote stream socket offers the same bearer as a subprotocol. Installed through the transport hook
 * the connection plugin already reads, rather than teaching that plugin about
 * Aeven.
 *
 * A Host 401 renews the bearer and retries once. When Aeven refuses the renewal
 * — here or in the background renewal — the session has ended and the page
 * loads the sign-in screen. A 401 to a request that presented no bearer is that
 * same answer from the other credential: the refresh cookie identified nobody,
 * so the session is gone however the API reads.
 *
 * Between sessions the hook presents nothing at all. A request made then would
 * be authenticated by whichever account replaced this one's, which is how a page
 * that restored one reader ends up reading another's Sessions.
 *
 * Must be called before the plugin graph boots: the connection builds its
 * caller once, from whatever the hook holds at that moment.
 * @param earlyReads - the reads the page may have sent before its client code loaded; their answers are offered to
 * the connection for the account and bearer this page runs as, and to no other.
 * @returns disposer stopping the background renewal; the page keeps the transport hook.
 */
export function installAuthenticatedTransport(earlyReads: readonly EarlyRead[] = []): () => void {
  const scope = globalThis as { __AVN_TRANSPORT__?: TransportHooks }
  const userId = session.userId
  const early = userId === null
    ? undefined
    : adoptEarlyRequests(window, { userId, bearer: bearerToken(userId) }, earlyReads)
  const existing = scope.__AVN_TRANSPORT__?.fetch
  const send = existing ?? ((input: URL, init: RequestInit) => globalThis.fetch(input, init))
  const sendWith = (input: URL, init: RequestInit, bearer: string | undefined): Promise<Response> => {
    const headers = new Headers(init.headers)
    if (bearer !== undefined) headers.set('Authorization', `Bearer ${bearer}`)
    return send(input, { ...init, headers })
  }
  /** The answer a page with no session of its own owes a caller. */
  const unauthorized = (): Response => new Response(null, { status: 401 })

  // The answers of an earlier install belonged to the session that install served.
  const { early: previous, ...hooks } = scope.__AVN_TRANSPORT__ ?? {}
  void previous
  scope.__AVN_TRANSPORT__ = {
    ...hooks,
    ...early === undefined ? {} : { early },
    fetch: async (input: URL, init: RequestInit): Promise<Response> => {
      if (pageIsLeaving()) return unauthorized()
      const bearer = await sessionBearer()
      // The call itself may have ended the session, and this document must not
      // reach the Host under the account that replaced it.
      if (pageIsLeaving()) return unauthorized()
      const response = await sendWith(input, init, bearer)
      if (response.status !== 401) return response
      if (bearer === undefined) {
        // Nothing was presented: the Host authenticated neither a bearer nor
        // the refresh cookie, so no renewal can restore this document's session.
        noteHostRefusal()
        leaveForSignIn()
        return response
      }
      const renewed = await sessionBearer(bearer)
      return renewed === undefined ? response : sendWith(input, init, renewed)
    },
    // A WebSocket cannot carry the header, and the refresh cookie it would send
    // instead belongs to whichever tab signed in last on this host — possibly
    // another account. The socket presents this page's bearer, and opens no
    // connection at all while the page holds none.
    socketCredential: async (): Promise<string> => {
      const bearer = pageIsLeaving() ? undefined : await sessionBearer()
      if (bearer === undefined || pageIsLeaving()) {
        throw new Error('ui-auth-aeven: this page holds no session to open a Host socket with')
      }
      return bearer
    },
  }
  // A page that boots again after an ended session installs the transport a
  // second time; the watcher that served the previous session stops here.
  stopWatching?.()
  // The connection plugin's credential handover route; a failed handover is
  // retried by the next renewal check or the next API call, which also carries it.
  const handOver = (token: string): void => {
    sendWith(new URL('api/credential', document.baseURI), { method: 'HEAD' }, token)
      .catch(() => { /* transport failure: the next check or API call hands the token over */ })
  }
  stopWatching = watchSession(handOver)
  return stopWatching
}

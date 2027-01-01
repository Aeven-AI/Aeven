/**
 * The Aeven API calls the authentication screens make.
 *
 * Authentication only: the Aeven client's AppService also carries chat, file
 * and transcription routes these screens never reach. Each route is sent the
 * credential it expects — the refresh cookie for the session routes, the bearer
 * for the profile.
 * @module
 */

import { appSignInRunning, clearAppSignIn } from './app-session.ts'
import { apiUrl } from './config.ts'
import { AevenApiError } from './errors.ts'
import { forgetCachedProfile, session, storage, type AevenProfile, type AevenProfileMedia } from './session.ts'
import { bearerToken, currentBearer, deleteBearerToken, setBearerToken, type SessionGrant } from './tokens.ts'
import { forgetEarlyReads } from '../../early-answers.ts'
import { tellFileCache } from './file-cache.ts'
import { beginSignOut } from './watch.ts'

import type { MfaAnswer } from '@aeven/client-ui-primitives'

let pendingMfaChallenge: string | undefined

export { AevenApiError } from './errors.ts'

/** Routes whose cookie is the proof that this browser registered the address, and no session. */
const SIGN_UP_ROUTES: ReadonlySet<string> = new Set(['/register', '/verify-email'])

/**
 * One JSON request against the Aeven API. During a sign-in to an app it neither sends the browser's Aeven session nor
 * stores the one the API answers with.
 * @param path - the route.
 * @param init - fetch options; credentials and content type are supplied.
 * @returns the decoded response body.
 * @throws {AevenApiError} when the API refuses the request.
 */
async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${apiUrl()}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
    ...appSignInRunning() && !SIGN_UP_ROUTES.has(path) ? { credentials: 'omit' as const } : {},
  })
  let body: unknown
  try {
    body = await response.json()
  } catch {
    // A body that is not JSON carries no error code; the status still does.
    body = {}
  }
  if (!response.ok) {
    const code = (body as { error?: unknown }).error
    throw new AevenApiError(typeof code === 'string' ? code : 'request-failed', response.status)
  }
  return body as T
}

/**
 * Adopt the session an authenticating route established.
 * @param grant - the user and access token the API answered with.
 */
function adopt(grant: SessionGrant): void {
  setBearerToken(grant.userId, grant.accessToken)
  storage.setItem('userId', grant.userId)
  session.userId = grant.userId
  session.userSignedIn = true
}

/**
 * Sign in with an email address and password.
 * @param email - the address.
 * @param password - the password.
 * @throws {AevenApiError} `mfa-required` when an authenticator challenge must complete before sign-in.
 */
export async function signIn(email: string, password: string): Promise<void> {
  acceptSignIn(await request<SessionGrant | { challenge: string }>('/login', {
    method: 'POST',
    credentials: 'include',
    body: JSON.stringify({ email, password }),
  }))
}

/**
 * Register a new account. The API answers with a verification challenge rather
 * than a session, so nothing is adopted here.
 * @param email - the address.
 * @param password - the password.
 * @throws {AevenApiError} `mfa-required` when an authenticator challenge must complete before sign-in.
 */
export async function signUp(email: string, password: string): Promise<void> {
  const answer = await request<{ challenge?: string }>('/register', {
    method: 'POST',
    credentials: 'include',
    body: JSON.stringify({ email, password }),
  })
  if (answer.challenge !== undefined) acceptSignIn({ challenge: answer.challenge })
}

/**
 * Complete registration with the emailed code.
 * @param email - the address being verified.
 * @param code - the code from the email.
 */
export async function verifyEmail(email: string, code: string): Promise<void> {
  const grant = await request<Partial<SessionGrant>>('/verify-email', {
    method: 'POST',
    credentials: 'include',
    body: JSON.stringify({ email, code }),
  })
  // Verification signs the user in when the API returns a grant; some flows
  // return only an acknowledgement and leave them at the sign-in screen.
  if (grant.userId !== undefined && grant.accessToken !== undefined) {
    adopt({ userId: grant.userId, accessToken: grant.accessToken })
  }
}

/**
 * Mail a fresh verification code to an address that registered and has not verified.
 * @param email - the address being verified.
 * @throws {AevenApiError} `email-already-verified` when there is nothing left to verify.
 */
export async function resendCode(email: string): Promise<void> {
  await request<unknown>('/resend-code', {
    method: 'POST',
    body: JSON.stringify({ email }),
  })
}

/**
 * Mail a password reset code. The API answers the same whether or not the
 * address holds an account.
 * @param email - the address to reset.
 */
export async function forgotPassword(email: string): Promise<void> {
  await request<unknown>('/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  })
}

/**
 * Check an emailed reset code without using it up, so the new password can be
 * asked for on a screen of its own.
 * @param email - the address being reset.
 * @param code - the code from the email.
 * @throws {AevenApiError} `invalid-code`, `expired-code`, or `too-many-attempts` when the code is refused.
 */
export async function checkResetCode(email: string, code: string): Promise<void> {
  await request<unknown>('/check-reset-code', {
    method: 'POST',
    body: JSON.stringify({ email, code }),
  })
}

/**
 * Replace the password with the emailed reset code. The API ends every session
 * the account holds and signs nobody in, so the reader signs in afterwards.
 * @param email - the address being reset.
 * @param code - the code from the email.
 * @param password - the new password.
 * @throws {AevenApiError} `invalid-code`, `expired-code`, or `too-many-attempts` when the code is refused.
 */
export async function resetPassword(email: string, code: string, password: string): Promise<void> {
  await request<unknown>('/reset-password', {
    method: 'POST',
    body: JSON.stringify({ email, code, password }),
  })
}

/**
 * Ask whether the account with an email signs in with a passkey, for the email-first passkey screen. An unknown
 * email answers like an account without passkeys.
 * @param email - the email the reader typed.
 * @returns true when the account has a passkey that signs in.
 */
export async function passkeyLookup(email: string): Promise<boolean> {
  const answer = await request<{ passkey?: unknown }>('/passkey/lookup', { method: 'POST', body: JSON.stringify({ email }) })
  return answer.passkey === true
}

/**
 * Complete a social sign-in from the values the provider redirected back with.
 * @param oAuthSession - the session identifier in the redirect.
 * @param oAuthChallenge - the challenge in the redirect.
 * @throws {AevenApiError} `mfa-required` when the account requires an authenticator code.
 */
export async function checkOauthToken(oAuthSession: string, oAuthChallenge: string): Promise<void> {
  acceptSignIn(await request<SessionGrant | { challenge: string }>('/check-oauth-token', {
    method: 'POST',
    credentials: 'include',
    body: JSON.stringify({ session: oAuthSession, challenge: oAuthChallenge }),
  }))
}

/**
 * The signed-in user's profile; the bearer is this route's credential.
 * @returns the profile, which is also adopted into the page session.
 * @throws {AevenApiError} when the API refuses the bearer.
 */
export async function getProfile(): Promise<AevenProfile> {
  const bearer = await currentBearer()
  const response = await fetch(`${apiUrl()}/get-profile`, {
    headers: { Authorization: `Bearer ${bearer}` },
  })
  if (!response.ok) throw new AevenApiError('profile-failed', response.status)
  const profile = await response.json() as AevenProfile
  session.adoptProfile(profile)
  return profile
}

/**
 * Sign out: invalidate the session at the API, then locally.
 *
 * The local credential is discarded whatever the API answered — a browser
 * holding a token for a user who has signed out is the one state worth
 * avoiding — and so are the files Aeven Web's service worker kept for the reader.
 * The page leaves its session before the API is asked, so nothing in it renews the
 * bearer or runs the gate while the caller moves the page on.
 */
export async function signOut(): Promise<void> {
  beginSignOut()
  try {
    await request<unknown>('/logout', { method: 'POST', credentials: 'include', body: '{}' })
  } finally {
    deleteBearerToken(session.userId)
    forgetEarlyReads(session.userId)
    // The kept profile is what would restore this reader through an outage, so
    // a deliberate sign-out has to discard it too.
    forgetCachedProfile()
    pendingMfaChallenge = undefined
    session.reset()
    // The files this browser kept for the reader go with the sign-out.
    tellFileCache(null)
  }
}

/**
 * End this tab's sign-in to an app, whose own tokens the app holds from here on. The API drops the session behind it;
 * the browser's Aeven session is another one and stays. Outside a sign-in to an app it does nothing.
 */
export function endAppSignIn(): void {
  if (!appSignInRunning()) return
  const bearer = bearerToken(session.userId)
  clearAppSignIn()
  session.reset()
  if (bearer === undefined) return
  // The page leaves for the app at once, so the request outlives it.
  void fetch(`${apiUrl()}/logout`, {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: '{}',
  }).catch(() => { /* an unreachable API keeps a session whose token nothing holds any more */ })
}

/** What `/set-display-name` answers with. */
interface DisplayNameGrant {
  /** The stored name, echoed back. */
  readonly displayName?: string
  /** Always true on a stored name; the screen reads it from the session instead. */
  readonly displayNameSet?: boolean
}

/**
 * Store the name Aeven shows for the reader.
 *
 * The name is the one thing about a reader every surface names them by — the
 * account menu, and the greeting a session opens with — so the API records it
 * against the account rather than the page. The bearer is this route's
 * credential, as it is for the profile.
 * @param displayName - the name to store, already stripped of what a reader cannot see.
 * @returns the name the API stored.
 * @throws {AevenApiError} when the API refuses the name or the bearer.
 */
export async function setDisplayName(displayName: string): Promise<string> {
  const bearer = await currentBearer()
  const answer = await request<DisplayNameGrant>('/set-display-name', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ displayName }),
  })
  const stored = answer.displayName ?? displayName
  session.adoptDisplayName(stored)
  return stored
}

/** What `/set-locale` answers with. */
interface LocaleGrant {
  /** The stored language, echoed back. */
  readonly locale?: string
}

/**
 * Store the language Aeven writes mail to this account in.
 *
 * The mail server reads the account rather than the page, so a choice kept only in the
 * browser would leave every message in English.
 * @param locale - the app's locale id, one of `en`, `es` or `zh`.
 * @returns the language the API stored.
 * @throws {AevenApiError} when the API refuses the language or the bearer.
 */
export async function setLocale(locale: string): Promise<string> {
  const bearer = await currentBearer()
  const answer = await request<LocaleGrant>('/set-locale', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ locale }),
  })
  return answer.locale ?? locale
}

/**
 * One call to Aeven's own account routes under `/api/cloud`, as the signed-in reader.
 *
 * The bearer is the credential; a 401 renews it once and repeats the call, the
 * same recovery the Host transport applies. These routes answer failures as
 * `{ error, code }`, so the thrown error carries `code` rather than the message.
 * @param path - the route below `/api/cloud`, starting with `/`.
 * @param init - method and body; the bearer and content type are supplied.
 * @returns the decoded response body.
 * @throws {AevenApiError} when the API refuses the call or the renewal.
 */
export async function cloud<T>(path: string, init: RequestInit = {}): Promise<T> {
  return bearerRoute<T>(`/api/cloud${path}`, init)
}

/**
 * One call to Aeven's own account routes under `/api/cloud`, as the signed-in reader, answered with the response
 * itself: a streamed body is read by the caller. A 401 renews the bearer once and repeats the call.
 * @param path - the route below `/api/cloud`, starting with `/`.
 * @param init - method, body, and signal; the bearer is supplied.
 * @returns the response, whatever its status.
 */
export async function cloudResponse(path: string, init: RequestInit = {}): Promise<Response> {
  const send = (bearer: string): Promise<Response> => fetch(`${apiUrl()}/api/cloud${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${bearer}` },
  })
  const bearer = await currentBearer()
  const response = await send(bearer)
  return response.status === 401 ? send(await currentBearer(bearer)) : response
}

/**
 * One call to Aeven's `/api/account` routes — export, deletion, restore — as the signed-in reader.
 *
 * These routes answer an account whose deletion is pending, which is what lets the restore screen reach them.
 * @param path - the route below `/api/account`, starting with `/`.
 * @param init - method and body; the bearer and content type are supplied.
 * @returns the decoded response body.
 * @throws {AevenApiError} carrying the route's error code when the API refuses the call or the renewal.
 */
export async function account<T>(path: string, init: RequestInit = {}): Promise<T> {
  return bearerRoute<T>(`/api/account${path}`, init)
}

/** The routes a report goes to and the people an account blocked are kept at. */
export type SafetyRoute = '/reports' | '/blocks' | `/blocks/${string}`

/**
 * One call to Aeven's `/api/reports` and `/api/blocks` routes as the signed-in reader.
 * @param route - the route below `/api`, starting with `/`.
 * @param init - method and body; the bearer and content type are supplied.
 * @returns the decoded response body.
 * @throws {AevenApiError} carrying the route's error code, such as `report-limit` or `block-limit`.
 */
export async function safety<T>(route: SafetyRoute, init: RequestInit = {}): Promise<T> {
  return bearerRoute<T>(`/api${route}`, init)
}

/**
 * One call to Aeven's `/api/app-sign-in` routes, which sign the reader in to an app site with their account.
 * @param path - the route below `/api/app-sign-in`, starting with `/`.
 * @param init - method and body; the bearer and content type are supplied.
 * @returns the decoded response body.
 * @throws {AevenApiError} carrying the route's error code, such as `invalid_client` or `invalid_redirect_uri`.
 */
export async function appSignIn<T>(path: string, init: RequestInit = {}): Promise<T> {
  return bearerRoute<T>(`/api/app-sign-in${path}`, init)
}

/**
 * One bearer-authenticated JSON call; a 401 renews the bearer once and repeats it.
 * @param route - the absolute route on the Aeven API.
 * @param init - method and body.
 * @returns the decoded response body.
 * @throws {AevenApiError} carrying the body's `code`, else its `error`, else `request-failed`.
 */
async function bearerRoute<T>(route: string, init: RequestInit): Promise<T> {
  const send = (bearer: string): Promise<Response> => fetch(`${apiUrl()}${route}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
  })
  const bearer = await currentBearer()
  let response = await send(bearer)
  if (response.status === 401) response = await send(await currentBearer(bearer))
  let body: unknown
  try {
    body = await response.json()
  } catch {
    // A body that is not JSON carries no error code; the status still does.
    body = {}
  }
  if (!response.ok) {
    const { code, error } = body as { code?: unknown; error?: unknown }
    const reason = typeof code === 'string' ? code : typeof error === 'string' ? error : 'request-failed'
    throw new AevenApiError(reason, response.status)
  }
  return body as T
}

/** What `/upload-avatar` and `/delete-avatar` answer with. */
export interface AvatarAnswer {
  /** The stored picture, absent once the account has none. */
  readonly avatar?: { readonly url?: string } | null
}

/**
 * Adopt the picture an avatar route answered with.
 * @param answer - the route's body.
 * @returns the profile media the account now has, or undefined when it has no picture.
 */
function adoptAvatar(answer: AvatarAnswer): AevenProfileMedia | undefined {
  const media = answer.avatar === undefined || answer.avatar === null
    ? undefined
    : { avatar: answer.avatar }
  session.adoptImage(media)
  return media
}

/**
 * Send the reader's multipart picture to an avatar route.
 *
 * The body is form data, which writes its own boundary, so no content type is
 * stated here: the bearer is the only header the route reads.
 * @param path - the avatar route.
 * @param body - the multipart body, or nothing for a route that takes none.
 * @returns the decoded answer.
 * @throws {AevenApiError} when the API refuses the picture or the bearer.
 */
async function postAvatar(path: string, body?: FormData): Promise<AvatarAnswer> {
  const bearer = await currentBearer()
  return request<AvatarAnswer>(path, {
    method: 'POST',
    credentials: 'include',
    headers: { Authorization: `Bearer ${bearer}` },
    ...body === undefined ? {} : { body },
  })
}

/**
 * Replace the reader's profile picture with the picture they picked.
 *
 * The account records the picture, so it is stored rather than drawn from this
 * page: the account menu, the next load, and every other client show it too.
 * @param image - the file the reader picked.
 * @returns the profile media the account now has.
 * @throws {AevenApiError} when the API refuses the picture or the bearer.
 */
export async function uploadAvatar(image: Blob): Promise<AevenProfileMedia | undefined> {
  const form = new FormData()
  form.append('file', image)
  return adoptAvatar(await postAvatar('/upload-avatar', form))
}

/**
 * Remove the reader's profile picture, leaving the initial in its place.
 * @returns nothing; the account answers with no picture.
 * @throws {AevenApiError} when the API refuses the bearer.
 */
export async function removeAvatar(): Promise<void> {
  adoptAvatar(await postAvatar('/delete-avatar'))
}

/** Accept an ordinary grant or retain a short-lived second-factor challenge in memory. */
function acceptSignIn(answer: SessionGrant | { challenge: string }): void {
  if ('challenge' in answer) {
    pendingMfaChallenge = answer.challenge
    throw new AevenApiError('mfa-required', 202)
  }
  pendingMfaChallenge = undefined
  adopt(answer)
}

/**
 * Whether this document holds the challenge issued by its first sign-in factor.
 * @returns false after reload, expiry, or completed sign-in.
 */
export function hasPendingMfaChallenge(): boolean {
  return pendingMfaChallenge !== undefined
}

/**
 * Call an authenticator operation with the current bearer or pending sign-in challenge.
 * @param action - enrollment, settings status, or second-factor completion.
 * @param code - authenticator or recovery code, when required.
 * @returns enrollment material, updated status, or a completed session.
 * @throws {AevenApiError} when the server rejects the credential or code.
 */
export async function mfa(action: 'status' | 'setup' | 'enable' | 'disable' | 'login', code?: string): Promise<MfaAnswer> {
  if (action === 'login' && pendingMfaChallenge === undefined) throw new AevenApiError('expired-code', 400)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (action !== 'login') headers.Authorization = `Bearer ${await currentBearer()}`
  const answer = await request<MfaAnswer & Partial<SessionGrant>>(`/mfa/${action}`, {
    method: action === 'status' ? 'GET' : 'POST',
    credentials: 'include', headers,
    ...action === 'status' ? {} : { body: JSON.stringify({ code, challenge: pendingMfaChallenge }) },
  }).catch((error: unknown) => {
    if (action === 'login' && error instanceof AevenApiError && error.message === 'expired-code') {
      pendingMfaChallenge = undefined
    }
    throw error
  })
  if (action === 'login') {
    if (typeof answer.userId !== 'string' || typeof answer.accessToken !== 'string') {
      throw new AevenApiError('request-failed', 502)
    }
    adopt({ userId: answer.userId, accessToken: answer.accessToken })
    pendingMfaChallenge = undefined
  }
  return answer
}

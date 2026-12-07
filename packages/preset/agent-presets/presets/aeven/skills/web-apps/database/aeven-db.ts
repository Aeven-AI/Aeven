// This app's Æven cloud database, and signing in to the app with an Æven account.
//
// `db` is a supabase-js client for the app's own PostgreSQL database. Before anyone signs in, its requests run as the
// `anon` role; after `signIn()`, as `authenticated`, and policies read the person's id with `auth.uid()`, their email
// with `auth.email()`, and their row in `auth.users` (id, email, name). Every table starts with row-level security
// on and no policy, so a table is closed to pages until a policy opens it.
//
// The three values come from the app's .env file, which the app_database tool's "enable" answers.
import { createClient } from '@supabase/supabase-js'

const DB_URL = import.meta.env.VITE_AEVEN_DB_URL as string
const DB_KEY = import.meta.env.VITE_AEVEN_DB_KEY as string
const SIGN_IN_URL = import.meta.env.VITE_AEVEN_SIGN_IN_URL as string

/** The signed-in person, as Æven shares them with this app. */
export interface AevenUser {
  /** The same UUID `auth.uid()` returns in a policy. */
  readonly id: string
  readonly email: string | null
  readonly name: string | null
}

interface StoredSession {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
  readonly user: AevenUser
}

interface TokenAnswer {
  readonly access_token: string
  readonly refresh_token: string
  readonly expires_in: number
  readonly user: AevenUser
}

const SESSION_KEY = `aeven-db:${DB_KEY}:session`
const PENDING_KEY = `aeven-db:${DB_KEY}:pending`
const listeners = new Set<(user: AevenUser | null) => void>()
let refreshing: Promise<StoredSession | null> | undefined

function readSession(): StoredSession | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as StoredSession | null
  } catch {
    return null
  }
}

function writeSession(session: StoredSession | null): void {
  if (session === null) localStorage.removeItem(SESSION_KEY)
  else localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  for (const listener of listeners) listener(session?.user ?? null)
}

async function requestTokens(body: Record<string, string>): Promise<StoredSession | null> {
  const response = await fetch(`${DB_URL}/auth/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  if (!response.ok) return null
  const answer = (await response.json()) as TokenAnswer
  return {
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token,
    expiresAt: Date.now() + answer.expires_in * 1000,
    user: answer.user,
  }
}

/** The signed-in person's access token, renewed a minute before it expires; null when nobody is signed in. */
async function accessToken(): Promise<string | null> {
  const session = readSession()
  if (session === null) return null
  if (session.expiresAt - 60_000 > Date.now()) return session.accessToken
  refreshing ??= requestTokens({ grant_type: 'refresh_token', refresh_token: session.refreshToken })
    .finally(() => { refreshing = undefined })
  let renewed: StoredSession | null
  try {
    renewed = await refreshing
  } catch {
    // Offline: the session stays for the next request, and this one runs signed out.
    return null
  }
  // A refused refresh token signs the person out.
  writeSession(renewed)
  return renewed?.accessToken ?? null
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The app's database. */
export const db = createClient(DB_URL, DB_KEY, { accessToken })

/** The signed-in person, or null. */
export function currentUser(): AevenUser | null {
  return readSession()?.user ?? null
}

/**
 * Follow sign-ins and sign-outs.
 * @returns a function that stops following.
 */
export function onUserChange(listener: (user: AevenUser | null) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Send the person to Æven to sign in; they come back to this page signed in, after `finishSignIn()` runs. */
export async function signIn(): Promise<void> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)))
  const redirectUri = `${location.origin}${location.pathname}`
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, redirectUri, back: location.href }))
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: DB_KEY,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  })
  location.assign(`${SIGN_IN_URL}?${query.toString()}`)
}

/**
 * Finish a sign-in when this page is where Æven returned the person to. Call it once when the app starts.
 * @returns the signed-in person, or null when nobody is signed in.
 */
export async function finishSignIn(): Promise<AevenUser | null> {
  const query = new URLSearchParams(location.search)
  const state = query.get('state')
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as
    | { verifier: string; state: string; redirectUri: string; back: string }
    | null
  if (state === null || pending === null || pending.state !== state) return currentUser()
  sessionStorage.removeItem(PENDING_KEY)
  const code = query.get('code')
  if (code !== null) {
    const session = await requestTokens({
      grant_type: 'authorization_code',
      code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirectUri,
    }).catch(() => null)
    if (session !== null) writeSession(session)
  }
  history.replaceState(history.state, '', pending.back)
  return currentUser()
}

/** Sign the person out of this app. */
export async function signOut(): Promise<void> {
  const session = readSession()
  writeSession(null)
  if (session === null) return
  await fetch(`${DB_URL}/auth/v1/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  }).catch(() => undefined)
}

/** A mail for `sendMail`. */
export interface AppMail {
  /** `me`: the signed-in person's own Æven address. `owner`: the app owner's, replying to the signed-in person. */
  readonly to: 'me' | 'owner'
  /** One line, at most 200 characters. */
  readonly subject: string
  /** Plain text, at most 10,000 characters; a blank line starts a new paragraph. */
  readonly text: string
  /** When to send it, at most 90 days ahead; now when left out. */
  readonly sendAt?: Date
  /** For a mail to `me`: replies go to the app owner. */
  readonly replyToOwner?: boolean
}

async function mailRequest(path: string, init: RequestInit): Promise<Response> {
  const token = await accessToken()
  if (token === null) throw new Error('Sign in to send mail')
  const response = await fetch(`${DB_URL}/mail/v1/${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  })
  if (!response.ok) {
    const answer = (await response.json().catch(() => ({}))) as { message?: string }
    throw new Error(answer.message ?? `Mail refused (${response.status})`)
  }
  return response
}

/**
 * Send a mail from this app, now or later, while someone is signed in. It goes only to their own address or to the
 * app owner, from the app's name at no-reply@aeven.app.
 * @returns the mail's id, for `cancelMail`, and when it is sent.
 */
export async function sendMail(mail: AppMail): Promise<{ id: string; sendAt: string }> {
  const response = await mailRequest('send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...mail, sendAt: mail.sendAt?.toISOString() }),
  })
  return (await response.json()) as { id: string; sendAt: string }
}

/** Cancel a mail this person scheduled with `sendMail` that has not been sent yet. */
export async function cancelMail(id: string): Promise<void> {
  await mailRequest(id, { method: 'DELETE' })
}
